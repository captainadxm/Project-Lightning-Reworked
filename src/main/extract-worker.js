const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { path7za } = require('7zip-bin');
const { spawn } = require('child_process');

const ZIP_LOCAL_FILE_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_DIR_SIGNATURE = 0x02014b50;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZSTD_COMPRESSION_METHOD = 93;

//Ráfaga mínima entre dos avisos de progreso hacia la ventana: más de uno cada
//150 ms solo satura el hilo principal sin que se note en pantalla.
const PROGRESS_MIN_INTERVAL_MS = 150;
//Trozo de salida de 7z que se conserva para diagnosticar un fallo. Nunca se
//guarda la salida completa: con 200 000 archivos son decenas de MB de texto.
const OUTPUT_TAIL_BYTES = 64 * 1024;
//7z se considera colgado si no imprime nada (ni un porcentaje) durante este
//tiempo. Evita la extracción «infinita» de un archivo corrupto.
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
//Tamaño de cada trozo del ZIP repartido entre procesos. Con 4 procesos en
//paralelo la barra avanza como mínimo cada 2-4 s en un SSD.
const ZIP_CHUNK_BYTES = 1.5 * 1024 * 1024 * 1024;

function post(message) {
  try {
    parentPort.postMessage(message);
  } catch {
    //El hilo principal ya no escucha: no hay nada que hacer.
  }
}

let lastProgressAt = 0;
let lastProgressPercent = -1;

/**
 * Avisa del progreso global respetando un ritmo razonable. El porcentaje
 * nunca retrocede: un 7z que reordena sus líneas no debe hacer parpadear la
 * barra hacia atrás.
 */
function reportProgress(percent, extra = {}) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  const now = Date.now();
  const isSame = value === lastProgressPercent;
  if (isSame && now - lastProgressAt < 1000) return;
  if (now - lastProgressAt < PROGRESS_MIN_INTERVAL_MS && !extra.force) return;
  lastProgressAt = now;
  lastProgressPercent = Math.max(lastProgressPercent, value);
  post({ type: 'progress', percent: lastProgressPercent, ...extra });
}

/**
 * Corrijo los permisos de ejecución en sistemas Unix (Linux/Mac).
 * El modo 0o755 da lectura/escritura/ejecución al dueño y lectura/ejecución a otros.
 */
function fixPermissions(binPath) {
  if (process.platform !== 'win32' && fs.existsSync(binPath)) {
    try {
      const stats = fs.statSync(binPath);
      if ((stats.mode & 0o111) === 0) { //Si no tiene el bit de ejecución
        fs.chmodSync(binPath, 0o755);
      }
    } catch (err) {
      console.error(`[Worker] Error chmod: ${err.message}`);
    }
  }
}

function resolveBundledBinary(winName, unixName) {
  const bin = process.platform === 'win32' ? winName : unixName;
  const dir = process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'linux');

  const resourcesPath = process.resourcesPath || '';
  const prod = path.join(resourcesPath, 'binaries', dir, bin);
  if (fs.existsSync(prod)) return prod;

  const dev = path.join(__dirname, '..', '..', 'binaries', dir, bin);
  if (fs.existsSync(dev)) return dev;

  return null;
}

function get7zFullPath() {
  const found = resolveBundledBinary('7z.exe', '7zz');
  //FALLBACK AL BINARIO QUE TRAE LA LIBRERÍA 7ZIP-BIN
  return found || path7za;
}

function getZstdFullPath() {
  const found = resolveBundledBinary('zstd.exe', 'zstd');
  if (!found) {
    throw new Error('No se encontró el binario de zstd en binaries/<plataforma>/. Descárgalo desde https://github.com/facebook/zstd/releases');
  }
  return found;
}

async function dirHasFiles(dir) {
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) return true;
      if (entry.isDirectory()) {
        const has = await dirHasFiles(path.join(dir, entry.name));
        if (has) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Espera a que el archivo esté libre de locks exclusivos (p. ej. un
 * antivirus escaneándolo justo tras el rename) antes de intentar leerlo.
 */
async function waitUntilFileReadable(filePath, { attempts = 30, intervalMs = 500 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      //Solo lectura: `r+` fallaría en un archivo de solo lectura sin necesidad.
      const handle = await fs.promises.open(filePath, 'r');
      await handle.close();
      return true;
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'ENOENT'].includes(err?.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  return false;
}

/**
 * Lanza 7z y devuelve { code, output } con solo la cola de la salida. El
 * porcentaje que imprime 7z (switch -bsp1) se reenvía a la ventana.
 *
 * `idleMs` mata el proceso si deja de dar señales de vida: un ZIP dañado
 * puede dejar a 7z esperando para siempre, que es justo el síntoma
 * «extrae sin fin» que había antes.
 */
function capture7z(args, { onProgress = null, onLine = null, idleMs = DEFAULT_IDLE_TIMEOUT_MS, onSpawn = null } = {}) {
  return new Promise((resolve, reject) => {
    const bin = get7zFullPath();
    fixPermissions(bin);

    const proc = spawn(bin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    onSpawn?.(proc);

    let tail = '';
    let errorLines = '';
    let lineBuffer = '';
    let lastActivity = Date.now();
    let settled = false;

    const handleData = (chunk) => {
      lastActivity = Date.now();
      const text = chunk.toString('utf8');
      tail += text;
      if (tail.length > OUTPUT_TAIL_BYTES * 2) tail = tail.slice(-OUTPUT_TAIL_BYTES);

      lineBuffer += text;
      const lines = lineBuffer.split(/[\r\n]+/);
      lineBuffer = lines.pop() || '';
      if (lineBuffer.length > 8192) lineBuffer = lineBuffer.slice(-8192);

      for (const line of lines) {
        //Los "ERROR: Data Error : <ruta>" son la materia prima de la
        //reparación zstd: se guardan aparte para que un archivo con miles de
        //errores no los empuje fuera de la cola de 64 KB.
        if (line.startsWith('ERROR')) {
          errorLines += `${line}\n`;
          if (errorLines.length > 1024 * 1024) errorLines = errorLines.slice(-512 * 1024);
        }
        if (onLine) onLine(line);
        if (!onProgress) continue;
        const match = /^\s*(\d{1,3})%/.exec(line);
        if (match) onProgress(Math.min(100, parseInt(match[1], 10)));
      }
    };

    proc.stdout.on('data', handleData);
    proc.stderr.on('data', handleData);

    const watchdog = setInterval(() => {
      if (settled) return;
      if (Date.now() - lastActivity < idleMs) return;
      settled = true;
      clearInterval(watchdog);
      try { proc.kill(); } catch { /* ya terminó */ }
      reject(new Error(`7z dejó de responder: sin progreso desde hace ${Math.round(idleMs / 60000)} min`));
    }, Math.min(15000, Math.max(1000, Math.floor(idleMs / 4))));
    watchdog.unref?.();

    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      fn();
    };

    proc.on('error', (err) => finish(() => reject(new Error(`No se pudo iniciar el binario 7z: ${err.message}`))));
    proc.on('close', (code) => finish(() => {
      const output = errorLines ? `${errorLines}\n${tail.slice(-OUTPUT_TAIL_BYTES)}` : tail.slice(-OUTPUT_TAIL_BYTES);
      resolve({ code, output });
    }));
  });
}

/**
 * Argumentos comunes de extracción:
 *  x      extraer con rutas completas
 *  -y     responder sí a todo
 *  -aoa   sobrescribir sin preguntar
 *  -mmt   multihilo
 *  -bsp1  porcentaje de progreso por la salida estándar
 *  -bb0   no listar cada archivo (con 200 000 entradas eso cuesta tiempo real)
 */
function extractionArgs(destDir, archivePath, password) {
  const args = ['x', '-y', '-aoa', '-mmt=on', '-bsp1', '-bb0', '-bso1', '-bse1'];
  if (password) args.push(`-p${password}`);
  args.push(`-o${destDir}`, archivePath);
  return args;
}

/**
 * Extrae de la salida de 7z las rutas relativas de las entradas que
 * fallaron con "Data Error" (típico de streams zstd con ventanas grandes
 * que el decoder embebido en 7-Zip no soporta).
 */
function parseFailingZipEntries(sevenZipErrorMessage) {
  const matches = [...sevenZipErrorMessage.matchAll(/ERROR:\s*Data Error\s*:\s*(.+)/gi)];
  return [...new Set(matches.map((m) => m[1].trim()).filter(Boolean))];
}

/**
 * Localiza el End Of Central Directory de un ZIP buscando su firma desde
 * el final del archivo (puede llevar un comentario de longitud variable).
 */
function findEOCD(tailBuffer) {
  const minEOCDSize = 22;
  for (let i = tailBuffer.length - minEOCDSize; i >= 0; i -= 1) {
    if (tailBuffer.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      return i;
    }
  }
  throw new Error('No se encontró el EOCD del ZIP (¿archivo corrupto o no es un ZIP?)');
}

/**
 * Lee un entero sin signo de 64 bits little-endian y lo convierte a
 * Number de JS, comprobando que no se pierda precisión (archivos por
 * encima de ~9 petabytes no son un caso realista aquí).
 */
function readZip64Value(buffer, offset) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('El ZIP usa un valor de 64 bits demasiado grande para representarlo con precisión');
  }
  return Number(value);
}

/**
 * Parsea el directorio central del ZIP a mano, sin depender de ningún
 * archivador externo, para poder leer los bytes crudos de una entrada
 * concreta y su método de compresión real.
 */
function readZipCentralDirectory(fd, fileSize) {
  const maxCommentSize = 65535;
  const tailSize = Math.min(fileSize, maxCommentSize + 22);
  const tailBuffer = Buffer.alloc(tailSize);
  fs.readSync(fd, tailBuffer, 0, tailSize, fileSize - tailSize);

  const eocdOffsetInTail = findEOCD(tailBuffer);
  let totalEntries = tailBuffer.readUInt16LE(eocdOffsetInTail + 10);
  let centralDirSize = tailBuffer.readUInt32LE(eocdOffsetInTail + 12);
  let centralDirOffset = tailBuffer.readUInt32LE(eocdOffsetInTail + 16);

  // No nos fiamos únicamente de que los campos de 32 bits muestren el
  // valor de escape 0xFFFFFFFF: algunos generadores de ZIP no del todo
  // conformes truncan el offset real a 32 bits en vez de usar el escape.
  // Si existe un localizador ZIP64 válido justo antes del EOCD estándar,
  // sus datos son la fuente de verdad y sustituyen a los de 32 bits.
  const locatorOffset = eocdOffsetInTail - 20;
  const hasZip64Locator = locatorOffset >= 0
    && tailBuffer.readUInt32LE(locatorOffset) === ZIP64_LOCATOR_SIGNATURE;

  if (hasZip64Locator) {
    const zip64EocdOffset = readZip64Value(tailBuffer, locatorOffset + 8);
    const zip64TailOffset = fileSize - tailSize;
    const zip64EocdWithinTail = zip64EocdOffset >= zip64TailOffset
      && zip64EocdOffset + 56 <= fileSize;

    if (zip64EocdWithinTail) {
      const zip64OffsetInTail = zip64EocdOffset - zip64TailOffset;
      if (tailBuffer.readUInt32LE(zip64OffsetInTail) === ZIP64_EOCD_SIGNATURE) {
        totalEntries = readZip64Value(tailBuffer, zip64OffsetInTail + 32);
        centralDirSize = readZip64Value(tailBuffer, zip64OffsetInTail + 40);
        centralDirOffset = readZip64Value(tailBuffer, zip64OffsetInTail + 48);
      }
    }
  }

  const cdBuffer = Buffer.alloc(centralDirSize);
  fs.readSync(fd, cdBuffer, 0, centralDirSize, centralDirOffset);

  const entries = [];
  let pos = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cdBuffer.readUInt32LE(pos) !== ZIP_CENTRAL_DIR_SIGNATURE) {
      throw new Error(`Firma de directorio central inválida en la entrada ${i}`);
    }
    const compressionMethod = cdBuffer.readUInt16LE(pos + 10);
    const compressedSize = cdBuffer.readUInt32LE(pos + 20);
    const uncompressedSize = cdBuffer.readUInt32LE(pos + 24);
    const fileNameLength = cdBuffer.readUInt16LE(pos + 28);
    const extraFieldLength = cdBuffer.readUInt16LE(pos + 30);
    const fileCommentLength = cdBuffer.readUInt16LE(pos + 32);
    const localHeaderOffset = cdBuffer.readUInt32LE(pos + 42);
    const fileName = cdBuffer.toString('utf8', pos + 46, pos + 46 + fileNameLength);
    const extraFieldStart = pos + 46 + fileNameLength;
    const extraFieldBuffer = cdBuffer.subarray(extraFieldStart, extraFieldStart + extraFieldLength);

    const entry = { fileName, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset };
    // Archivos >4GB (o con offset >4GB dentro del ZIP) marcan estos campos
    // como 0xFFFFFFFF y guardan el valor real de 64 bits en el extra field
    // ZIP64 (header id 0x0001) de esta misma entrada.
    applyZip64ExtraField(entry, extraFieldBuffer);

    entries.push(entry);
    pos += 46 + fileNameLength + extraFieldLength + fileCommentLength;
  }

  return entries;
}

/**
 * Si el directorio central marcó compressedSize/uncompressedSize/
 * localHeaderOffset con el valor de escape 0xFFFFFFFF, busca el extra
 * field ZIP64 (header id 0x0001) de la misma entrada y sustituye esos
 * campos por sus valores reales de 64 bits. El orden de los campos
 * dentro del extra field es fijo: solo aparecen los que de verdad
 * necesitaban el escape, en este orden: uncompressedSize, compressedSize,
 * localHeaderOffset, diskNumber.
 */
function applyZip64ExtraField(entry, extraFieldBuffer) {
  const ZIP64_ESCAPE_32 = 0xffffffff;
  const needsUncompressed = entry.uncompressedSize === ZIP64_ESCAPE_32;
  const needsCompressed = entry.compressedSize === ZIP64_ESCAPE_32;
  const needsLocalHeaderOffset = entry.localHeaderOffset === ZIP64_ESCAPE_32;

  if (!needsUncompressed && !needsCompressed && !needsLocalHeaderOffset) return;

  let pos = 0;
  while (pos + 4 <= extraFieldBuffer.length) {
    const headerId = extraFieldBuffer.readUInt16LE(pos);
    const dataSize = extraFieldBuffer.readUInt16LE(pos + 2);
    const dataStart = pos + 4;

    if (headerId === 0x0001) {
      let offset = dataStart;
      if (needsUncompressed) { entry.uncompressedSize = readZip64Value(extraFieldBuffer, offset); offset += 8; }
      if (needsCompressed) { entry.compressedSize = readZip64Value(extraFieldBuffer, offset); offset += 8; }
      if (needsLocalHeaderOffset) { entry.localHeaderOffset = readZip64Value(extraFieldBuffer, offset); offset += 8; }
      return;
    }

    pos = dataStart + dataSize;
  }

  throw new Error(`"${entry.fileName}" necesita el extra field ZIP64 pero no se encontró`);
}

/**
 * Lee los bytes crudos (todavía comprimidos) de una entrada del ZIP,
 * calculando el offset real de los datos a partir de su local file header
 * (su longitud de nombre/extra puede diferir de la del directorio central).
 */
function getZipEntryDataOffset(fd, entry) {
  const localHeaderBuf = Buffer.alloc(30);
  fs.readSync(fd, localHeaderBuf, 0, 30, entry.localHeaderOffset);

  if (localHeaderBuf.readUInt32LE(0) !== ZIP_LOCAL_FILE_SIGNATURE) {
    throw new Error(`Firma de local file header inválida para ${entry.fileName}`);
  }

  const fileNameLength = localHeaderBuf.readUInt16LE(26);
  const extraFieldLength = localHeaderBuf.readUInt16LE(28);
  return entry.localHeaderOffset + 30 + fileNameLength + extraFieldLength;
}

/**
 * Copia el rango de bytes crudos (todavía comprimidos) de una entrada del
 * ZIP a un archivo aparte, por streaming. Nunca carga el contenido
 * completo en memoria: con entradas de varios GB (p. ej. un .ucas de
 * Unreal Engine), meterlo entero en un Buffer de JS revienta el límite
 * de heap de un worker thread mucho antes de acercarse al límite real
 * de RAM del sistema.
 */
function streamZipEntryToFile(archivePath, dataOffset, compressedSize, destFilePath) {
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(archivePath, {
      start: dataOffset,
      end: dataOffset + compressedSize - 1
    });
    const writeStream = fs.createWriteStream(destFilePath);

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      readStream.destroy();
      writeStream.destroy();
      reject(err);
    };

    readStream.on('error', fail);
    writeStream.on('error', fail);
    writeStream.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve();
    });

    readStream.pipe(writeStream);
  });
}

/**
 * Descomprime un archivo zstd crudo usando el binario oficial de zstd
 * (soporta --long para ventanas grandes, a diferencia del decoder
 * embebido en 7-Zip). Escribe directamente en el archivo final: antes se
 * descomprimía a un temporal y luego se movía, lo que duplicaba el
 * tráfico de disco de cada entrada reparada.
 */
function runZstdDecompress(inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    const bin = getZstdFullPath();
    const args = ['-d', '--long=31', '-f', '-q', inputPath, '-o', outputPath];
    const proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    let stdout = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (err) => reject(new Error(`No se pudo iniciar zstd: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`zstd falló con código ${code}: ${(stdout + '\n' + stderr).trim() || '(sin salida)'}`));
      }
    });
  });
}

/**
 * Ejecuta tareas asíncronas con un máximo de concurrencia. Al primer fallo
 * se cancelan las que aún no han empezado y se espera a las que ya corren.
 */
async function runPool(items, limit, worker) {
  let next = 0;
  let failure = null;

  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      if (failure) return;
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        await worker(items[index], index);
      } catch (err) {
        failure = failure || err;
        return;
      }
    }
  });

  await Promise.all(runners);
  if (failure) throw failure;
}

/**
 * Repara únicamente las entradas indicadas (las que 7z reportó como
 * "Data Error"), leyéndolas directamente del ZIP y descomprimiéndolas
 * con el zstd oficial. No toca el resto de archivos ya extraídos por 7z.
 *
 * Los temporales viven junto al destino (mismo volumen) y el resultado se
 * escribe directamente en su ruta final: antes cada entrada pasaba por
 * %TEMP%, se descomprimía en %TEMP% y luego se copiaba entre discos.
 */
async function repairZstdEntries(archivePath, destDir, failingRelativePaths) {
  const repairDir = path.join(destDir, '.pl-zstd-tmp');
  await fs.promises.mkdir(repairDir, { recursive: true });

  const fd = fs.openSync(archivePath, 'r');
  try {
    const fileSize = fs.statSync(archivePath).size;
    const entries = readZipCentralDirectory(fd, fileSize);
    const total = failingRelativePaths.length;
    let done = 0;

    post({ type: 'phase', phase: 'repair', total });

    //--long=31 puede reservar hasta 2 GB por proceso zstd: en equipos con
    //poca RAM se repara de uno en uno.
    const repairConcurrency = os.freemem() >= 6 * 1024 * 1024 * 1024 ? 2 : 1;
    await runPool(failingRelativePaths, repairConcurrency, async (relPath, index) => {
      const normalized = relPath.replace(/\\/g, '/');
      const entry = entries.find((e) => e.fileName.replace(/\\/g, '/') === normalized);

      if (!entry) {
        console.warn(`[Worker] No se encontró la entrada "${relPath}" en el directorio central del ZIP`);
        return;
      }
      if (entry.compressionMethod !== ZSTD_COMPRESSION_METHOD) {
        console.warn(`[Worker] "${relPath}" no usa zstd (método ${entry.compressionMethod}), no se puede reparar por esta vía`);
        return;
      }

      console.log(`[Worker] Reparando "${relPath}" vía zstd directo (${entry.compressedSize} bytes comprimidos)...`);
      const dataOffset = getZipEntryDataOffset(fd, entry);
      const tmpInput = path.join(repairDir, `entry-${index}.zst`);
      const destPath = path.join(destDir, relPath);

      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      try {
        await streamZipEntryToFile(archivePath, dataOffset, entry.compressedSize, tmpInput);
        await runZstdDecompress(tmpInput, destPath);
      } catch (err) {
        await fs.promises.rm(destPath, { force: true }).catch(() => {});
        throw err;
      } finally {
        await fs.promises.rm(tmpInput, { force: true }).catch(() => {});
      }

      const outputStats = await fs.promises.stat(destPath).catch(() => null);
      if (!outputStats || outputStats.size !== entry.uncompressedSize) {
        await fs.promises.rm(destPath, { force: true }).catch(() => {});
        throw new Error(
          `Tamaño descomprimido no coincide para "${relPath}" ` +
          `(obtenido ${outputStats?.size ?? 0}, esperado ${entry.uncompressedSize})`
        );
      }

      done += 1;
      reportProgress(90 + (done / Math.max(1, total)) * 9, { phase: 'repair' });
    });
  } finally {
    fs.closeSync(fd);
    await fs.promises.rm(repairDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Pide a 7z la lista de entradas del ZIP (directorio central) para poder
 * repartir la extracción. Devuelve null si el listado no es fiable.
 */
async function listZipEntries(archivePath, password) {
  const args = ['l', '-slt', '-ba', '-sccUTF-8'];
  if (password) args.push(`-p${password}`);
  args.push(archivePath);

  //El listado se procesa línea a línea: un ZIP con 200 000 entradas genera
  //decenas de MB de texto y no hace falta guardarlo entero en memoria.
  const entries = [];
  let current = null;

  const flush = () => {
    if (!current) return;
    if (current.name && current.name !== archivePath && !current.isArchive) entries.push(current);
    current = null;
  };

  const onLine = (line) => {
    if (line.startsWith('Path = ')) {
      flush();
      current = { name: line.slice(7), size: 0, isDir: false, isArchive: false };
      return;
    }
    if (!current) return;
    if (line === 'Folder = +') current.isDir = true;
    else if (line.startsWith('Type = ')) current.isArchive = true;
    else if (line.startsWith('Size = ')) current.size = parseInt(line.slice(7), 10) || 0;
  };

  const { code } = await capture7z(args, { onLine, idleMs: 5 * 60 * 1000 });
  flush();
  if (code !== 0 && code !== 1) return null;

  return entries;
}

/**
 * Agrupa las entradas en trozos contiguos de tamaño parecido. Contiguos y
 * no intercalados: cada proceso lee una región seguida del archivo, que es
 * mucho mejor para el disco que cuatro lecturas que se cruzan.
 */
function planZipChunks(entries, chunkBytes) {
  const chunks = [];
  let current = { names: [], bytes: 0 };

  for (const entry of entries) {
    if (entry.isDir || !entry.name) continue;
    //Un archivo mayor que el trozo objetivo va solo: no se puede partir.
    if (current.names.length > 0 && current.bytes + entry.size > chunkBytes) {
      chunks.push(current);
      current = { names: [], bytes: 0 };
    }
    current.names.push(entry.name);
    current.bytes += Math.max(entry.size, 1);
    if (current.bytes >= chunkBytes) {
      chunks.push(current);
      current = { names: [], bytes: 0 };
    }
  }

  if (current.names.length > 0) chunks.push(current);
  return chunks.filter((chunk) => chunk.names.length > 0);
}

function parallelProcessCount(totalBytes) {
  //Ajuste manual para soporte: PL_EXTRACT_PROCS=1 vuelve al 7z de siempre.
  const override = parseInt(process.env.PL_EXTRACT_PROCS || '', 10);
  if (Number.isFinite(override) && override > 0) return Math.max(1, Math.min(16, override));

  const cores = os.cpus()?.length || 4;
  //Aprovecha la mitad de los núcleos: la descompresión deflate satura un
  //núcleo por proceso y el resto del sistema sigue respondiendo.
  const wanted = Math.max(2, Math.floor(cores / 2));
  return Math.max(1, Math.min(6, wanted, cores));
}

/**
 * Tamaño de trozo que deja varias tandas por proceso: con trozos justos no
 * hay forma de repartir el trabajo cuando un proceso va más rápido que otro.
 */
function zipChunkSize(totalBytes, processes) {
  const perProcess = totalBytes / Math.max(1, processes);
  const wanted = Math.ceil(perProcess / 3);
  return Math.max(128 * 1024 * 1024, Math.min(ZIP_CHUNK_BYTES, wanted));
}

/**
 * Extrae un ZIP plano con varios procesos 7z en paralelo, cada uno con su
 * propia lista de archivos (-i@lista). 7-Zip descomprime deflate en un solo
 * hilo: repartir las entradas entre procesos es lo que hace que la
 * extracción pase de ~200 MB/s a varios cientos de MB/s.
 *
 * Devuelve false si el ZIP no se puede tratar así (cifrado raro, archivo
 * único, listado dudoso): el llamador cae entonces en el 7z de siempre.
 */
async function tryExtractZipParallel(archivePath, destDir, { password = null, entries } = {}) {
  if (process.platform !== 'win32') return false;
  const files = (entries || []).filter((entry) => !entry.isDir && entry.size >= 0);
  if (files.length < 4) return false;

  //7z compara la lista de -i@ con el nombre guardado en el ZIP usando la
  //página de códigos del sistema: cualquier nombre con acentos o japonés se
  //queda fuera sin dar error (y los comodines * ? harían lo mismo). En ese
  //caso se usa la extracción normal, que sí los trata bien.
  const filterSafe = files.every((entry) => /^[\x20-\x7e]+$/.test(entry.name) && !/[*?]/.test(entry.name));
  if (!filterSafe) {
    console.log('[Worker] El ZIP contiene nombres no ASCII: se extrae con un solo proceso');
    return false;
  }

  const totalBytes = files.reduce((sum, entry) => sum + Math.max(entry.size, 1), 0);
  if (totalBytes < 256 * 1024 * 1024) return false;

  const processes = parallelProcessCount(totalBytes);
  const chunks = planZipChunks(files, zipChunkSize(totalBytes, processes));
  if (chunks.length < 2) return false;

  const workers = Math.min(processes, chunks.length);
  console.log(`[Worker] ZIP grande: ${files.length} archivos, ${(totalBytes / 1073741824).toFixed(1)} GB, ${chunks.length} trozos, ${workers} procesos en paralelo`);

  const listsDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pl-7z-lists-'));
  const running = new Set();
  let doneBytes = 0;
  let failed = false;

  try {
    await runPool(chunks, workers, async (chunk, index) => {
      if (failed) return;
      const listPath = path.join(listsDir, `chunk-${index}.txt`);
      await fs.promises.writeFile(listPath, `${chunk.names.join('\r\n')}\r\n`, 'utf8');

      //-scsUTF-8: sin esto 7z lee la lista de archivos con la página de
      //códigos ANSI y cualquier nombre con acentos o japonés se ignora en
      //silencio (8 de 9 archivos extraídos sin ningún error).
      const args = ['x', '-y', '-aoa', '-mmt=on', '-bb0', '-bsp0', '-bso1', '-bse1', '-scsUTF-8'];
      if (password) args.push(`-p${password}`);
      args.push(`-o${destDir}`, `-i@${listPath}`, archivePath);

      //Con procesos en paralelo el porcentaje de 7z es el del archivo
      //completo, no el del trozo: el progreso real se calcula por trozos.
      const { code, output } = await capture7z(args, {
        onSpawn: (proc) => {
          if (failed) {
            try { proc.kill(); } catch { /* ignore */ }
            return;
          }
          running.add(proc);
          proc.on('close', () => running.delete(proc));
        }
      });

      await fs.promises.rm(listPath, { force: true }).catch(() => {});

      if (code !== 0 && code !== 1) {
        failed = true;
        throw new Error(`7z falló con código ${code} en el trozo ${index + 1}/${chunks.length}: ${output.trim() || '(sin salida)'}`);
      }

      //Un patrón de -i@ que no encaja no da error: 7z termina con 0 y no
      //extrae nada. El recuento del resumen es la única prueba fiable.
      const filesMatch = /^Files:\s*(\d+)\s*$/m.exec(output);
      const extractedCount = filesMatch ? parseInt(filesMatch[1], 10) : -1;
      if (extractedCount !== chunk.names.length) {
        failed = true;
        throw new Error(`Extracción incompleta en el trozo ${index + 1}/${chunks.length}: ${extractedCount} de ${chunk.names.length} archivos`);
      }

      doneBytes += chunk.bytes;
      reportProgress(Math.min(89, (doneBytes / totalBytes) * 89), { phase: 'extract' });
    });
  } catch (err) {
    //Ningún 7z puede seguir escribiendo cuando el llamador ya va a relanzar
    //la extracción completa: se matan todos antes de devolver el error.
    failed = true;
    throw err;
  } finally {
    for (const proc of running) {
      try { proc.kill(); } catch { /* ya terminó */ }
    }
    await fs.promises.rm(listsDir, { recursive: true, force: true }).catch(() => {});
  }

  return true;
}

/**
 * Extrae con 7z. Si falla por "Data Error" en entradas zstd concretas
 * (streams de audio/vídeo con ventanas grandes que el decoder embebido
 * en 7-Zip no soporta), repara solo esas entradas leyendo el ZIP a mano
 * y descomprimiéndolas con el zstd oficial. Es una operación 100% local
 * sobre el archivo ya descargado: no repite ninguna descarga.
 */
async function extractWithZstdRepair(archivePath, destDir, { password = null, ext = '' } = {}) {
  if (ext === '.zip') {
    const entries = await listZipEntries(archivePath, password).catch((err) => {
      console.warn(`[Worker] No se pudo listar el ZIP, se usa 7z normal: ${err.message}`);
      return null;
    });

    if (entries) {
      post({ type: 'phase', phase: 'extract' });
      const parallel = await tryExtractZipParallel(archivePath, destDir, { password, entries }).catch((err) => {
        console.warn(`[Worker] Extracción en paralelo descartada: ${err.message}`);
        return false;
      });
      if (parallel) return;
    }
  }

  const { code, output } = await capture7z(extractionArgs(destDir, archivePath, password), {
    //Se reserva el tramo 90-99 para la reparación de entradas zstd.
    onProgress: (percent) => reportProgress(percent * 0.89, { phase: 'extract' })
  });
  if (code === 0 || code === 1) return;

  const failingPaths = parseFailingZipEntries(output);
  if (failingPaths.length === 0) {
    throw new Error(`7z falló con código ${code}: ${output.trim() || '(sin salida)'}`);
  }

  console.warn(`[Worker] 7z falló en ${failingPaths.length} archivo(s) con Data Error, reparando con zstd directo...`);
  await repairZstdEntries(archivePath, destDir, failingPaths);
}

async function run() {
  const { archivePath, destDir, ext, password } = workerData || {};
  if (!archivePath || !destDir) {
    return { ok: false, error: 'Faltan rutas de origen o destino' };
  }

  //SOPORTE PARA LOS MÁS COMUNES INCLUYENDO ARCHIVOS DIVIDIDOS (.001)
  const supported = ['.zip', '.rar', '.7z', '.001', '.exe'];
  if (!supported.includes(ext?.toLowerCase())) {
    return { ok: false, error: `Extensión ${ext} no soportada` };
  }

  if (!fs.existsSync(archivePath)) {
    return { ok: false, error: `El archivo no existe todavía: ${archivePath}` };
  }

  try {
    const fileReadable = await waitUntilFileReadable(archivePath);
    if (!fileReadable) {
      return { ok: false, error: 'El archivo sigue bloqueado o no está disponible para extracción' };
    }

    await extractWithZstdRepair(archivePath, destDir, { password, ext: ext || path.extname(archivePath) });

    //VERIFICACIÓN FINAL: EL DIRECTORIO DE DESTINO TIENE ARCHIVOS?
    const hasFiles = await dirHasFiles(destDir);
    return { ok: true, hasFiles };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

run()
  .then((res) => post({ type: 'done', ...res }))
  .catch((err) => post({ type: 'done', ok: false, error: err?.message || String(err) }));
