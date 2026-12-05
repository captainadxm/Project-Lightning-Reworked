param(
    [int]$InstaladorPid = 0,
    [string]$RutaInstalador = '',
    [string]$EjecutarInstalador = '',
    [string]$LogRuta = '',
    [string]$PidRuta = '',
    [int]$TimeoutSegundos = 3600,
    [int]$PadrePid = 0,
    [string]$DestinoInstalacion = ''
)

# ─────────────────────────────────────────────────────────────────────────────
# Cliqueur d'installateur (setup.exe des repacks, NSIS / Inno Setup / MSI).
# Ne touche QUE les fenêtres des processus issus de l'installateur lancé :
# l'utilisateur peut continuer à travailler pendant l'installation.
#
# Sortie ligne par ligne, lue par Electron :
#   CLICK|<titre fenêtre>|<bouton>
#   KEY|<titre fenêtre>|ENTER
#   DONE|<secondes>
#   STOP|<raison>
#   WARN|<message>
# ─────────────────────────────────────────────────────────────────────────────

$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# Sortie double : stdout (appel direct) + fichier (appel élevé via UAC, sans pipes).
$script:LogRuta = $LogRuta
function Emitir {
    param([string]$linea)
    try { [Console]::Out.WriteLine($linea) } catch { }
    if ($script:LogRuta) {
        try { Add-Content -LiteralPath $script:LogRuta -Value $linea -Encoding UTF8 } catch { }
    }
}

if ($PidRuta) {
    try { Set-Content -LiteralPath $PidRuta -Value $PID -Encoding ASCII } catch { }
}

# Mode élevé : le script tourne en admin (fenêtre UAC acceptée par l'utilisateur)
# et lance lui-même setup.exe pour pouvoir cliquer dans ses fenêtres élevées.
if ($EjecutarInstalador) {
    try {
        $dirExe = [System.IO.Path]::GetDirectoryName($EjecutarInstalador)
        $proc = Start-Process -FilePath $EjecutarInstalador -WorkingDirectory $dirExe -PassThru
        if ($proc) {
            $InstaladorPid = [int]$proc.Id
            $RutaInstalador = $EjecutarInstalador
        }
    } catch {
        Emitir ('WARN|lancement eleve impossible: ' + $_.Exception.Message)
    }
}

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class PlWin32
{
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;

    public static string Title(IntPtr hWnd)
    {
        int n = GetWindowTextLength(hWnd);
        if (n <= 0) return string.Empty;
        StringBuilder sb = new StringBuilder(n + 2);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }
}
'@

$UIA = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$condBoton = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, $CT::Button)
$condCheck = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, $CT::CheckBox)
$condRadio = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, $CT::RadioButton)

# Boutons qui font avancer l'installation (fr / en / es / de / pt / it / nl).
$RX_AVANZAR = '(continuer|continue|suivant|suivante|next|weiter|fortfahren|siguiente|continuar|avanti|volgende|suiv|^ok$|^oui$|^yes$|^ja$|^si$|^sí$|sim|valider|valideren|installer|install|instalar|instal|terminer|termine|finish|finalizar|finaliser|beenden|abschließen|schliessen|^fermer$|^close$|^done$|^accept$|accepter|^acepto$|^akzeptieren$)'
# Jamais cliqués : retour, annulation, désinstallation, refus de licence.
$RX_PELIGRO = "(annuler|cancel|abbrechen|abort|abandon|retour|^back$|zurück|atrás|volver|quitter|^quit$|^exit$|désinstall|desinstall|uninstall|remove|supprimer|ignorer|skip|n.{0,2}accepte pas|do not accept|not accept|nicht akzeptieren|no acepto|start menu|menu demarrer|menú inicio)"
# Cases à cocher à activer : licence, composants, mises à jour, lancement final.
$RX_MARCAR = '(accept|accepter|j. accepte|i agree|akzeptieren|zustimmen|acepto|aceitar|accetto|agree|update|mettre à jour|mettre a jour|actualizar|aktualisieren|installer|install|instalar|launch|lancer|ejecutar|^run|démarrer|demarrer|^start)'
# Limite mémoire de l'installeur (repacks lourds) : seulement sur machine <= 8 Go.
$RX_LIMITE_RAM = '(limit installer|2 gb of ram|ram usage|limiter.*ram|limite.*ram|memoria ram|arbeitsspeicher)'

$ramGB = 0
try {
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem -Property TotalPhysicalMemory -ErrorAction Stop
    if ($cs -and $cs.TotalPhysicalMemory) { $ramGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) }
} catch { }
Emitir ('RAM|' + $ramGB + '|limite=' + ($ramGB -gt 0 -and $ramGB -le 8.5))

$destino = ''
if ($DestinoInstalacion) { $destino = $DestinoInstalacion.TrimEnd('\') }


$inicio = Get-Date
$ultimoClick = (Get-Date).AddSeconds(-10)
$ultimaTecla = (Get-Date).AddSeconds(-10)
$ultimaActividad = Get-Date
$ultimaVentana = Get-Date
$teclas = 0
$clics = 0
$ciclosVacio = 0
$rutaLower = ''
if ($RutaInstalador) { $rutaLower = $RutaInstalador.ToLowerInvariant() }
$dirInstalador = ''
if ($RutaInstalador) { try { $dirInstalador = [System.IO.Path]::GetDirectoryName($RutaInstalador) } catch { } }
$dirLower = ''
if ($dirInstalador) { $dirLower = $dirInstalador.ToLowerInvariant() }
$pidsIniciales = $null
$firmas = @{}
$marcados = @{}
$vistas = @{}

function Get-TablaProcesos {
    $tabla = @{}
    try {
        $lista = Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, ExecutablePath, Name -ErrorAction Stop
    } catch {
        try { $lista = Get-WmiObject -Class Win32_Process -Property ProcessId, ParentProcessId, ExecutablePath, Name } catch { $lista = @() }
    }
    foreach ($p in $lista) {
        if ($null -eq $p) { continue }
        $tabla[[int]$p.ProcessId] = [pscustomobject]@{
            Pid  = [int]$p.ProcessId
            Pp   = [int]$p.ParentProcessId
            Exe  = [string]$p.ExecutablePath
            Name = [string]$p.Name
        }
    }
    return $tabla
}

function Get-IdsPermitidos($tabla, $raiz) {
    $ids = New-Object System.Collections.Generic.HashSet[int]
    if (-not $tabla.ContainsKey($raiz)) { return ,$ids }
    $cola = New-Object System.Collections.Generic.Queue[int]
    $cola.Enqueue($raiz)
    while ($cola.Count -gt 0) {
        $actual = $cola.Dequeue()
        if ($ids.Contains($actual)) { continue }
        [void]$ids.Add($actual)
        foreach ($clave in $tabla.Keys) {
            if ($tabla[$clave].Pp -eq $actual -and -not $ids.Contains($clave)) { $cola.Enqueue($clave) }
        }
    }
    return ,$ids
}

function Focus-Ventana([IntPtr]$hWnd) {
    if ($hWnd -eq [IntPtr]::Zero) { return }
    [void][PlWin32]::ShowWindow($hWnd, 9)   # SW_RESTORE
    [void][PlWin32]::SetForegroundWindow($hWnd)
    $fg = [PlWin32]::GetForegroundWindow()
    if ($fg -ne $hWnd) {
        [uint32]$fgPid = 0
        [uint32]$hPid = 0
        $fgTid = [PlWin32]::GetWindowThreadProcessId($fg, [ref]$fgPid)
        $hTid = [PlWin32]::GetWindowThreadProcessId($hWnd, [ref]$hPid)
        if ($fgTid -ne 0 -and $hTid -ne 0) {
            [void][PlWin32]::AttachThreadInput($fgTid, $hTid, $true)
            [void][PlWin32]::SetForegroundWindow($hWnd)
            [void][PlWin32]::AttachThreadInput($fgTid, $hTid, $false)
        }
    }
}

function Click-Raton($elemento) {
    try {
        $r = $elemento.Current.BoundingRectangle
        if ($r.IsEmpty) { return $false }
        $x = [int]($r.X + ($r.Width / 2))
        $y = [int]($r.Y + ($r.Height / 2))
        if ($x -lt 0 -or $y -lt 0) { return $false }
        [void][PlWin32]::SetCursorPos($x, $y)
        Start-Sleep -Milliseconds 60
        [PlWin32]::mouse_event([PlWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 50
        [PlWin32]::mouse_event([PlWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
        return $true
    } catch { return $false }
}

function Pulsar-Boton($boton, $ventana) {
    try {
        $patron = $boton.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $patron.Invoke()
        return $true
    } catch { }
    try {
        $legacy = $boton.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern)
        $legacy.DoDefaultAction()
        return $true
    } catch { }
    # Dernier recours : clic souris réel, après avoir ramené la fenêtre au premier plan.
    if ($null -ne $ventana) {
        try { Focus-Ventana ([IntPtr]$ventana.Current.NativeWindowHandle) } catch { }
        Start-Sleep -Milliseconds 120
    }
    return (Click-Raton $boton)
}

function Marcar-Opcion($elemento) {
    try {
        $patron = $elemento.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
        if ($patron.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) {
            $patron.Toggle()
            return $true
        }
        return $false
    } catch { }
    try {
        $sel = $elemento.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
        if (-not $sel.Current.IsSelected) { $sel.Select(); return $true }
    } catch { }
    # Habillage maison : clic souris sur la case.
    return (Click-Raton $elemento)
}

function Get-Huella($ventana) {
    try {
        $todos = $ventana.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $nombres = New-Object System.Collections.Generic.List[string]
        $i = 0
        foreach ($d in $todos) {
            if ($i -ge 40) { break }
            $nombres.Add([string]$d.Current.Name)
            $i++
        }
        return ($nombres -join '~')
    } catch { return '' }
}

function Get-NombreTitulo($elemento) {
    try { return [string]$elemento.Current.Name } catch { return '' }
}

# Page « dossier d'installation » : force le chemin voulu (SSD de jeux) avant Next.
function Ajustar-Carpeta($ventana) {
    if (-not $destino) { return $false }
    try {
        $condEdit = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, $CT::Edit)
        $edits = $ventana.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condEdit)
        foreach ($e in $edits) {
            try {
                $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                $valor = [string]$vp.Current.Value
            } catch { continue }
            if (-not $valor) { continue }
            if ($valor -notmatch '^[a-zA-Z]:\\|^\\\\') { continue }
            $actual = $valor.TrimEnd('\')
            if ($actual -ieq $destino) { return $false }
            $hecho = $false
            try { $vp.SetValue($destino); $hecho = $true } catch {
                try {
                    $e.SetFocus()
                    Start-Sleep -Milliseconds 120
                    [System.Windows.Forms.SendKeys]::SendWait('^a')
                    [System.Windows.Forms.SendKeys]::SendWait($destino)
                    $hecho = $true
                } catch { }
            }
            if ($hecho) {
                Emitir ('FILL|' + (Get-NombreTitulo $ventana) + '|' + $destino)
                return $true
            }
            return $false
        }
    } catch { }
    return $false
}

Emitir ("START|pid=" + $InstaladorPid + "|exe=" + $RutaInstalador)
Emitir ("DESTINO|" + $destino)

while (((Get-Date) - $inicio).TotalSeconds -lt $TimeoutSegundos) {

    if ($PadrePid -gt 0) {
        $padre = Get-Process -Id $PadrePid -ErrorAction SilentlyContinue
        if (-not $padre) { Emitir 'STOP|app fermee'; break }
    }

    $tabla = Get-TablaProcesos
    $ids = Get-IdsPermitidos $tabla $InstaladorPid

    # Cibles annexes : installateur recopié dans %TEMP% (NSIS), processus élevé
    # (UAC), lanceur de vérification du repack. On ne prend que les NOUVEAUX
    # processus dont le nom est celui d'un installateur.
    if ($null -eq $pidsIniciales) {
        $pidsIniciales = @{}
        foreach ($clave in $tabla.Keys) { $pidsIniciales[$clave] = $true }
    }
    foreach ($clave in $tabla.Keys) {
        if ($pidsIniciales.ContainsKey($clave)) { continue }
        $nombreProceso = [string]$tabla[$clave].Name
        $exe = [string]$tabla[$clave].Exe
        $exeLower = ''
        if ($exe) { $exeLower = $exe.ToLowerInvariant() }
        if ($nombreProceso -match '(?i)^(setup|install|installer|ns[a-z0-9]{1,8}\.tmp|is-[a-z0-9]+\.tmp|unins\d+|quicksfv|quick_sfv|dxsetup|directx|dxwebsetup|vcredist|dotnet|netfx|prereq)') {
            [void]$ids.Add($clave)
            continue
        }
        if (-not $exeLower) { continue }
        if ($rutaLower -and $exeLower -eq $rutaLower) { [void]$ids.Add($clave); continue }
        if ($dirLower -and $exeLower.StartsWith($dirLower) -and $nombreProceso -match '(?i)setup|install|installer') {
            [void]$ids.Add($clave)
        }
    }

    if ($ids.Count -eq 0) {
        # Fin de l'installateur principal : on reste présent quelques secondes,
        # le temps que le repack lance DirectX / Visual C++.
        $inactivo = ((Get-Date) - $ultimaActividad).TotalSeconds
        $limite = 15
        if ($clics -gt 0) { $limite = 30 }
        if ($inactivo -ge $limite) {
            $seg = [int]((Get-Date) - $inicio).TotalSeconds
            Emitir ("DONE|" + $seg + "|clics=" + $clics)
            break
        }
        Start-Sleep -Milliseconds 700
        continue
    }
    $ciclosVacio = 0
    $ultimaActividad = Get-Date

    $ventanas = @()
    try {
        $todas = $UIA::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($v in $todas) {
            try {
                $vp = [int]$v.Current.ProcessId
                if (-not $ids.Contains($vp)) { continue }
                if ($v.Current.IsOffscreen) { continue }
                $ventanas += $v
            } catch { }
        }
    } catch {
        Emitir ('WARN|enumeration fenetres: ' + $_.Exception.Message)
    }

    if ($ventanas.Count -gt 0) { $ultimaVentana = Get-Date }
    if ($ids.Count -gt 0 -and $ventanas.Count -eq 0) {
        # Processus encore vivants mais plus aucune fenêtre : on ne s'éternise pas.
        if (((Get-Date) - $ultimaVentana).TotalSeconds -gt 30) {
            $seg = [int]((Get-Date) - $inicio).TotalSeconds
            Emitir ("DONE|" + $seg + "|clics=" + $clics)
            break
        }
    }

    $hecho = $false
    foreach ($ventana in $ventanas) {
        if ($hecho) { break }
        $titulo = Get-NombreTitulo $ventana

        # Une page doit être affichée depuis ~1 s avant qu'on la manipule :
        # les installeurs dessinent parfois la fenêtre avant ses contrôles.
        $huella = Get-Huella $ventana
        $clavePagina = $titulo + '|' + $huella
        if (-not $vistas.ContainsKey($clavePagina)) {
            $vistas[$clavePagina] = Get-Date
            continue
        }
        if (((Get-Date) - $vistas[$clavePagina]).TotalSeconds -lt 1.0) { continue }

        # 0. Dossier d'installation : on force le SSD de jeux configuré.
        if (Ajustar-Carpeta $ventana) {
            $ultimaActividad = Get-Date
            $hecho = $true
            Start-Sleep -Milliseconds 400
            continue
        }

        # 1. Cases à cocher / boutons radio : licence, composants, lancement, RAM.
        foreach ($cond in @($condRadio, $condCheck)) {
            try {
                $opciones = $ventana.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
                foreach ($op in $opciones) {
                    $nombre = Get-NombreTitulo $op
                    if (-not $nombre) { continue }
                    $hayQueMarcar = $false
                    if ($nombre -match "(?i)$RX_LIMITE_RAM") {
                        $hayQueMarcar = ($ramGB -gt 0 -and $ramGB -le 8.5)
                    } elseif ($nombre -match "(?i)$RX_MARCAR" -and $nombre -notmatch "(?i)$RX_PELIGRO") {
                        $hayQueMarcar = $true
                    }
                    if (-not $hayQueMarcar) { continue }
                    $claveMarcado = $titulo + '|' + $nombre
                    if ($marcados.ContainsKey($claveMarcado)) { continue }
                    if (Marcar-Opcion $op) {
                        $marcados[$claveMarcado] = $true
                        $clics++
                        Emitir ('CLICK|' + $titulo + '|' + $nombre)
                        $ultimoClick = Get-Date
                        $ultimaActividad = Get-Date
                        $hecho = $true
                        break
                    }
                }
            } catch { }
            if ($hecho) { break }
        }
        if ($hecho) { Start-Sleep -Milliseconds 700; continue }

        # 2. Boutons Continuer / Suivant / Installer / Terminer / OK.
        $candidato = $null
        try {
            $botones = $ventana.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condBoton)
            foreach ($b in $botones) {
                try {
                    if (-not $b.Current.IsEnabled) { continue }
                    if ($b.Current.IsOffscreen) { continue }
                    $nombre = [string]$b.Current.Name
                    if (-not $nombre) { continue }
                    if ($nombre -match "(?i)$RX_PELIGRO") { continue }
                    if ($nombre -match "(?i)$RX_AVANZAR") { $candidato = $b; break }
                } catch { }
            }
        } catch { }

        # 2b. Habillages WinForms / boutons dessinés : tout élément feuille dont
        #     le libellé correspond (ControlType.Pane, Custom, Image...).
        if ($null -eq $candidato) {
            try {
                $todosElementos = $ventana.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                foreach ($el in $todosElementos) {
                    try {
                        if ($el.Current.IsOffscreen) { continue }
                        $nombreEl = [string]$el.Current.Name
                        if (-not $nombreEl) { continue }
                        if ($nombreEl -match "(?i)$RX_PELIGRO") { continue }
                        if ($nombreEl -notmatch "(?i)$RX_AVANZAR") { continue }
                        $hijos = $el.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
                        if ($hijos.Count -gt 0) { continue }
                        $candidato = $el
                        break
                    } catch { }
                }
            } catch { }
        }

        if ($null -ne $candidato) {
            $nombreBoton = Get-NombreTitulo $candidato
            $firma = $titulo + '|' + $nombreBoton
            $veces = 0
            if ($firmas.ContainsKey($firma)) { $veces = [int]$firmas[$firma] }
            # Un contrôle qui ne réagit pas après 3 essais : on laisse le clavier.
            if ($veces -lt 3) {
                $huellaAntes = Get-Huella $ventana
                if (Pulsar-Boton $candidato $ventana) {
                    Start-Sleep -Milliseconds 400
                    $huellaDespues = Get-Huella $ventana
                    # La page a changé : le compteur repart de zéro.
                    if ($huellaDespues -and $huellaDespues -ne $huellaAntes) { $firmas = @{} }
                    else { $firmas[$firma] = $veces + 1 }
                    $clics++
                    $ultimoClick = Get-Date
                    Emitir ('CLICK|' + $titulo + '|' + $nombreBoton)
                    $hecho = $true
                    Start-Sleep -Milliseconds 900
                    continue
                }
            }
        }

        # 3. Repli clavier : Entrée = bouton par défaut de l'installeur.
        if (-not $hecho -and $ventanas.Count -eq 1) {
            $espera = ((Get-Date) - $ultimoClick).TotalSeconds
            $esperaTecla = ((Get-Date) - $ultimaTecla).TotalSeconds
            if ($espera -ge 6 -and $esperaTecla -ge 3 -and $teclas -lt 8) {
                $h = [IntPtr]$ventana.Current.NativeWindowHandle
                if ($h -ne [IntPtr]::Zero) {
                    Focus-Ventana $h
                    Start-Sleep -Milliseconds 150
                    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
                    $teclas++
                    $ultimaTecla = Get-Date
                    Emitir ('KEY|' + $titulo + '|ENTER')
                }
            }
        }
    }

    Start-Sleep -Milliseconds 650
}

if (((Get-Date) - $inicio).TotalSeconds -ge $TimeoutSegundos) {
    Emitir ('STOP|timeout')
}
