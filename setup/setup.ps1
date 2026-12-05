<#
.SYNOPSIS
    Installe (ou met à jour) les modifications Lightning sur Project Lightning.

.DESCRIPTION
    Pour un PC qui a déjà Project Lightning — ou qui ne l'a pas encore : le script télécharge alors
    la dernière version officielle, puis y applique le paquet (design, hub d'émulation, gestionnaire
    de mods, sources et débit).

    1. trouve l'installation (registre Windows + emplacements habituels) ;
    2. si elle manque, télécharge l'installeur de la dernière version officielle et le lance ;
    3. sauvegarde resources\app.asar en app.asar.bak (l'original) ;
    4. extrait l'original, copie les fichiers du paquet, repacke à l'identique (fichiers natifs
       « unpacked » conservés) et remplace app.asar ;
    5. écrit une empreinte pour ne rien refaire si tout est déjà en place.

    Pour revenir à l'application d'origine : setup.ps1 -Restore

    [rework] CE QUE LE SETUP TOUCHE — ET CE QU'IL NE TOUCHE JAMAIS
    Touché (uniquement dans le dossier de l'app, ex. %APPDATA%\ProjectLightningV5\resources) :
      app.asar, app.asar.unpacked (seulement si les fichiers natifs changent), app.asar.bak
      (l'ORIGINAL officiel, jamais remplacé par une version modifiée), app.asar.bak-<date>
      (ancienne sauvegarde d'origine conservée), app.asar.bak-modifie-<date> (sauvegarde
      reconnue comme modifiée, mise de côté), app.asar.design.sha256, app.asar.design-src.sha256.
      Si aucun original intact n'existe, l'installeur officiel est relancé (il ne remplace que
      les fichiers de l'app).
    Écrit en plus : un seul petit fichier, %APPDATA%\project-lightning-data\nettoyage-apres-maj.flag
      (seulement si ce dossier existe déjà), lu puis supprimé par l'app pour lancer la réparation
      des restes de téléchargement après une mise à jour.
    Jamais touchés : le dossier des jeux (C:\Project Lightning Games ou celui choisi), la
      bibliothèque (biblioteca.db), l'état des téléchargements, les réglages (config.json,
      localStorage) ni aucun autre fichier de %APPDATA%\project-lightning-data. Les fichiers
      temporaires vont dans %TEMP% et y sont supprimés.

.EXAMPLE
    Double-clic sur Installer-le-design.cmd

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File setup.ps1 -AppDir "D:\Project Lightning"
#>
[CmdletBinding()]
param(
    [string]$AppDir,
    [switch]$Restore,
    [switch]$Forcer,       # accepte une version de l'app différente de celle du paquet
    [switch]$NePasLancer,  # ne relance pas l'app à la fin
    [switch]$Silencieux    # aucune question : réponses par défaut (fermer l'app, continuer)
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$payloadRoot = Join-Path $here 'payload'
$srcRoot = Join-Path $payloadRoot 'src'
$list = Join-Path $payloadRoot 'files.txt'
$tool = Join-Path $payloadRoot 'asar-tool.js'
$versionPaquet = (Get-Content -LiteralPath (Join-Path $payloadRoot 'version.txt') -Raw).Trim()   # version de Project Lightning visée par le paquet

function Step([string]$m) { Write-Host "-> $m" -ForegroundColor Cyan }
function Demander([string]$question, [bool]$defaut = $true) {
    if ($Silencieux) { return $defaut }
    $r = Read-Host "$question (o/n)"
    return ($r -match '^[oOyY]')
}
function Get-AppVersion([string]$dir) {
    $exe = Join-Path $dir 'Project Lightning.exe'
    if (-not (Test-Path -LiteralPath $exe)) { return $null }
    $v = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
    if (-not $v) { return $null }
    $p = @($v.Trim() -split '[^\d]+' | Where-Object { $_ -ne '' } | Select-Object -First 3)
    while ($p.Count -lt 3) { $p += '0' }
    return [version]($p -join '.')
}
function Get-AppProcess([string]$dir) {
    Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) }
}
function Fermer-App([string]$dir, [string]$pourquoi) {
    $run = Get-AppProcess $dir
    if (-not $run) { return }
    if (-not (Demander "Project Lightning est ouvert. Le fermer maintenant pour $pourquoi ?")) {
        throw "Ferme Project Lightning (y compris dans la barre d'état), puis relance le setup."
    }
    $run | Stop-Process -Force -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 20 -and (Get-AppProcess $dir); $i++) { Start-Sleep -Milliseconds 250 }
    if (Get-AppProcess $dir) { throw "Project Lightning ne se ferme pas : ferme-le à la main, puis relance le setup." }
}
function Get-Sha([string]$p) { (Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash }

# [rework] Lit l'en-tête d'un app.asar sans l'extraire : version (package.json) et présence de
# fichiers propres à Reworked (une ancienne version du paquet n'a pas toujours design-version.json).
function Read-AsarInfo([string]$p) {
    $info = @{ Ok = $false; Reworked = $false; Version = $null }
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { return $info }
    $fs = $null
    try {
        $fs = [System.IO.File]::Open($p, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $br = New-Object System.IO.BinaryReader($fs)
        $null = $br.ReadUInt32()
        $headerSize = $br.ReadUInt32()
        $null = $br.ReadUInt32()
        $len = $br.ReadUInt32()
        if ($len -le 0 -or $len -gt 64MB) { return $info }
        $json = [System.Text.Encoding]::UTF8.GetString($br.ReadBytes([int]$len))
        $info.Reworked = [regex]::IsMatch($json, '"(design-version\.json|liquid\.css|glass-pages\.css|design-updater\.js|mods-manager\.js|emulators\.js|reco-store\.js)":')
        Add-Type -AssemblyName System.Web.Extensions
        $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $ser.MaxJsonLength = [int]::MaxValue
        $ser.RecursionLimit = 1000
        $h = $ser.DeserializeObject($json)
        $pk = $h['files']['package.json']
        if ($pk -and $pk.ContainsKey('offset')) {
            $fs.Position = 8 + [int64]$headerSize + [int64]$pk['offset']
            $txt = [System.Text.Encoding]::UTF8.GetString($br.ReadBytes([int]$pk['size']))
            $m = [regex]::Match($txt, '"version"\s*:\s*"([^"]+)"')
            if ($m.Success) { $info.Version = $m.Groups[1].Value }
        }
        $info.Ok = $true
    } catch { $info.Ok = $false }
    finally { if ($fs) { $fs.Dispose() } }
    return $info
}

# [rework] Un original officiel intact, prévu pour la version du paquet (ou -Forcer).
function Test-OriginalPropre($info) {
    return ($info -and $info.Ok -and -not $info.Reworked -and (-not $info.Version -or $info.Version -eq $versionPaquet -or $Forcer))
}

# [rework] Cherche, parmi les anciennes sauvegardes du dossier resources, l'original officiel le plus récent.
function Find-OriginalPropre([string]$dir) {
    Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'app.asar?*' -and $_.Name -ne 'app.asar' -and $_.Name -notlike '*.sha256' } |
        Sort-Object LastWriteTime -Descending |
        Where-Object { $i = Read-AsarInfo $_.FullName; $i.Ok -and -not $i.Reworked -and $i.Version -eq $versionPaquet } |
        Select-Object -First 1
}

function Test-App([string]$dir) {
    if (-not $dir) { return $null }
    $d = $dir.Trim().Trim('"')
    if (Test-Path -LiteralPath (Join-Path $d 'resources\app.asar')) { return (Resolve-Path -LiteralPath $d).Path }
    return $null
}

function Chercher-App {
    $candidats = New-Object System.Collections.Generic.List[string]
    foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
        try {
            Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Project\s*Lightning' } | ForEach-Object {
                if ($_.InstallLocation) { $candidats.Add($_.InstallLocation) }
                if ($_.DisplayIcon) {
                    $icone = ($_.DisplayIcon -replace '"', '') -replace ',-?\d+$', ''
                    if ($icone) { $candidats.Add((Split-Path -Parent $icone)) }
                }
            }
        } catch {}
    }
    foreach ($c in @(
            (Join-Path $env:APPDATA 'ProjectLightningV5'),
            (Join-Path $env:LOCALAPPDATA 'Programs\Project Lightning'),
            (Join-Path $env:LOCALAPPDATA 'Programs\ProjectLightningV5'),
            (Join-Path ${env:ProgramFiles} 'Project Lightning'),
            (Join-Path ${env:ProgramFiles(x86)} 'Project Lightning')
        )) { if ($c) { $candidats.Add($c) } }
    foreach ($c in $candidats) { $ok = Test-App $c; if ($ok) { return $ok } }
    return $null
}

function Installer-Base([string]$raison) {
    Step $raison
    # Toujours la version pour laquelle le paquet a été préparé (pas « la dernière ») : nos fichiers lui correspondent.
    $headers = @{ 'User-Agent' = 'Project-Lightning-Setup'; 'Accept' = 'application/vnd.github+json' }
    $releases = Invoke-RestMethod -Uri 'https://api.github.com/repos/LightnigFast/Project-Lightning/releases?per_page=30' -Headers $headers
    $release = @($releases) | Where-Object { ($_.tag_name -replace '^v', '') -eq $versionPaquet -or ($_.tag_name -replace '^v', '') -eq "$versionPaquet.0" } | Select-Object -First 1
    if (-not $release) { throw "La version officielle $versionPaquet est introuvable sur GitHub. Installe-la à la main, puis relance le setup." }
    $asset = @($release.assets) | Where-Object { $_.name -like '*.exe' } | Select-Object -First 1
    if (-not $asset) { throw "Aucun installeur Windows dans la version $($release.tag_name)." }
    $tmp = Join-Path $env:TEMP ("ProjectLightning-" + ($release.tag_name -replace '[^\w.-]', '') + ".exe")
    if (-not (Test-Path -LiteralPath $tmp) -or (Get-Item -LiteralPath $tmp).Length -ne $asset.size) {
        Write-Host ("   Téléchargement de l'installeur officiel {0} ({1:N0} Mo)…" -f $release.tag_name, ($asset.size / 1MB))
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmp -UseBasicParsing
        if ((Get-Item -LiteralPath $tmp).Length -ne $asset.size) { Remove-Item -LiteralPath $tmp -Force; throw "Téléchargement incomplet : relance le setup." }
    }
    $code = $null
    if ($Silencieux) {
        $p = Start-Process -FilePath $tmp -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -PassThru; $null = $p.Handle; $p.WaitForExit()
        $code = $p.ExitCode
        # L'installeur officiel refuse le mode silencieux (code 2) : on passe à l'installation normale.
        if ($code -ne 0) { Write-Host "   L'installeur officiel demande une installation normale." -ForegroundColor DarkGray }
    }
    if ($code -ne 0) {
        Step "Installeur officiel ouvert : clique sur Suivant jusqu'à la fin, le setup continue ensuite"
        # (pas de -Wait : il attendrait aussi l'app que l'installeur démarre à la fin)
        $p = Start-Process -FilePath $tmp -PassThru; $null = $p.Handle; $p.WaitForExit()
        $code = $p.ExitCode
    }
    if ($code -ne 0) { throw "Installation officielle annulée ou échouée (code $code). Relance le setup pour réessayer." }
    # L'installeur officiel peut démarrer l'app à la fin : on la ferme pour appliquer les modifications.
    Start-Sleep -Seconds 2
    $dir = Chercher-App
    if ($dir) { Get-AppProcess $dir | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 800 }
}

# ── Cible ────────────────────────────────────────────────────────────────────
if (-not $AppDir) { $AppDir = Chercher-App }
if (-not $AppDir -and -not $Restore) {
    Installer-Base "Project Lightning n'est pas installé : installation de la version officielle $versionPaquet"
    $AppDir = Chercher-App
}
if (-not $AppDir) { throw "Project Lightning introuvable. Indique son dossier avec -AppDir `"D:\chemin\ProjectLightningV5`"." }

$res = Join-Path $AppDir 'resources'
$asar = Join-Path $res 'app.asar'
$bak = Join-Path $res 'app.asar.bak'
$marker = Join-Path $res 'app.asar.design.sha256'
if (-not (Test-Path -LiteralPath $asar)) { throw "app.asar introuvable : $asar" }
# [rework] Garde-fou : le setup n'agit jamais dans les données de l'app ni dans un dossier de jeux.
$appDirPlein = [System.IO.Path]::GetFullPath($AppDir).TrimEnd('\') + '\'
foreach ($interdit in @((Join-Path $env:APPDATA 'project-lightning-data'), 'C:\Project Lightning Games')) {
    $i = [System.IO.Path]::GetFullPath($interdit).TrimEnd('\') + '\'
    if ($appDirPlein.StartsWith($i, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Dossier refusé (données ou jeux) : $AppDir" }
}
Write-Host "Installation : $AppDir"
if (-not $Restore) {
    $cible = [version]$versionPaquet
    $actuelle = Get-AppVersion $AppDir
    Write-Host ("   version installée : {0} ; modifications prévues pour : {1}" -f $(if ($actuelle) { $actuelle } else { 'inconnue' }), $cible)
    if ($actuelle -and $actuelle -lt $cible) {
        Fermer-App $AppDir 'la mettre à jour'
        Installer-Base "Mise à jour de Project Lightning $actuelle vers la version officielle $cible"
        $AppDir = Chercher-App
        if (-not $AppDir) { throw "Project Lightning introuvable après la mise à jour." }
        $res = Join-Path $AppDir 'resources'; $asar = Join-Path $res 'app.asar'; $bak = Join-Path $res 'app.asar.bak'; $marker = Join-Path $res 'app.asar.design.sha256'
        $actuelle = Get-AppVersion $AppDir
        if ($actuelle -and $actuelle -lt $cible) { throw "La mise à jour n'a pas été faite (version $actuelle). Relance le setup." }
    } elseif ($actuelle -and $actuelle -gt $cible -and -not $Forcer) {
        Write-Warning "Project Lightning $actuelle est plus récent que la version prévue ($cible) : certaines pages pourraient revenir à l'ancien style ou mal fonctionner."
        if (-not (Demander "Appliquer quand même les modifications ?" $false)) { Write-Host "Annulé : rien n'a été modifié."; return }
        $Forcer = $true
    }
}

# ── Retour arrière ───────────────────────────────────────────────────────────
if ($Restore) {
    if (-not (Test-Path -LiteralPath $bak)) { throw "Aucune sauvegarde : $bak" }
    Fermer-App $AppDir "restaurer l'original"
    Step "Restauration de l'original (app.asar.bak)"
    Copy-Item -LiteralPath $bak -Destination $asar -Force
    if ((Get-Sha $asar) -ne (Get-Sha $bak)) { throw "Empreinte différente après restauration." }
    foreach ($m in @($marker, (Join-Path $res 'app.asar.design-src.sha256'))) { if (Test-Path -LiteralPath $m) { Remove-Item -LiteralPath $m -Force } }
    Write-Host "OK : application d'origine restaurée." -ForegroundColor Green
    return
}

# ── App fermée ───────────────────────────────────────────────────────────────
Fermer-App $AppDir 'appliquer les modifications'

# ── Empreinte du paquet : rien à faire s'il est déjà appliqué ───────────────
function Get-PaquetFingerprint {
    $lignes = Get-Content -LiteralPath $list -Encoding UTF8 | Where-Object { $_ -and -not $_.TrimStart().StartsWith('#') }
    $acc = foreach ($rel in $lignes) {
        $f = Join-Path $srcRoot ($rel.Trim() -replace '/', '\')
        $h = if (Test-Path -LiteralPath $f) { Get-Sha $f } else { 'absent' }
        "$rel=$h"
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    -join ($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes(($acc -join "`n"))) | ForEach-Object { $_.ToString('X2') })
}
$empreinte = Get-PaquetFingerprint
if ((Test-Path -LiteralPath $marker) -and ((Get-Content -LiteralPath $marker -Raw).Trim() -eq (Get-Sha $asar))) {
    $srcMark = Join-Path $res 'app.asar.design-src.sha256'
    if ((Test-Path -LiteralPath $srcMark) -and ((Get-Content -LiteralPath $srcMark -Raw).Trim() -eq $empreinte)) {
        Write-Host "Déjà à jour : rien à faire." -ForegroundColor Green
        return
    }
}

# ── Node : celui du PC, sinon l'Electron de l'app en mode Node ──────────────
$nodeExe = $null
$electronNode = $false
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $nodeExe = $cmd.Source } else {
    $exeApp = Join-Path $AppDir 'Project Lightning.exe'
    if (-not (Test-Path -LiteralPath $exeApp)) { throw "Node.js est introuvable et l'exécutable de l'app aussi : impossible de repacker." }
    $env:ELECTRON_RUN_AS_NODE = '1'
    $nodeExe = $exeApp
    $electronNode = $true
    Write-Host "   Node.js absent : utilisation de l'Electron de l'app comme interpréteur." -ForegroundColor DarkGray
}

# Lance asar-tool.js. Avec l'Electron de l'app (exe GUI), « & » ne l'attendrait pas : Start-Process -Wait.
function Invoke-Outil {
    param([string]$Commande, [string[]]$Chemins)
    if ($electronNode) {
        $ligne = (@($tool, $Commande) + $Chemins | ForEach-Object { '"' + ($_ -replace '"', '') + '"' }) -join ' '
        $out = [System.IO.Path]::GetTempFileName()
        $err = [System.IO.Path]::GetTempFileName()
        $p = Start-Process -FilePath $nodeExe -ArgumentList $ligne -NoNewWindow -Wait -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
        $texte = ((Get-Content -LiteralPath $out -Raw -ErrorAction SilentlyContinue) + (Get-Content -LiteralPath $err -Raw -ErrorAction SilentlyContinue))
        Remove-Item -LiteralPath $out, $err -ErrorAction SilentlyContinue
        return @{ code = $p.ExitCode; texte = $texte }
    }
    $texte = (& $nodeExe $tool $Commande @Chemins 2>&1 | Out-String)
    return @{ code = $LASTEXITCODE; texte = $texte }
}

$work = Join-Path $env:TEMP ("pl-setup-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
try {
    # ── Sauvegarde de l'original ───────────────────────────────────────────
    # [rework] Avant : un app.asar « ni l'original ni notre version » (ancien Reworked dont
    # l'empreinte ne correspond plus, ou sauvegarde faite sous un autre nom par un ancien
    # setup) était pris pour une mise à jour de l'éditeur : la version MODIFIÉE devenait
    # app.asar.bak, et le paquet suivant s'appliquait sur des fichiers déjà modifiés.
    # Maintenant : un ancien Reworked est reconnu (empreintes, fichiers propres au paquet dans
    # l'asar) et le nouveau paquet s'applique sur l'original conservé.
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $cur = Get-Sha $asar
    $infoAsar = Read-AsarInfo $asar
    $notre = $null; if (Test-Path -LiteralPath $marker) { $notre = (Get-Content -LiteralPath $marker -Raw).Trim() }
    $ancienSetup = $null
    try { $ancienSetup = (Get-Content -LiteralPath (Join-Path $AppDir 'lightning-setup.json') -Raw -ErrorAction Stop | ConvertFrom-Json).asarSha256 } catch {}
    $estReworked = $infoAsar.Reworked -or ($notre -and $cur -eq $notre) -or ($ancienSetup -and $cur -eq $ancienSetup.ToUpper())
    $infoBak = Read-AsarInfo $bak
    if ((Test-Path -LiteralPath $bak) -and -not (Test-OriginalPropre $infoBak)) {
        # Sauvegarde modifiée (ancien bogue) ou d'une autre version : mise de côté, jamais effacée.
        Write-Warning "app.asar.bak n'est pas l'original officiel $versionPaquet : gardé en app.asar.bak-modifie-$stamp."
        Move-Item -LiteralPath $bak -Destination "$bak-modifie-$stamp"
        $infoBak = Read-AsarInfo $bak
    }
    if (Test-Path -LiteralPath $bak) {
        if ($estReworked) {
            Write-Host "   Reworked déjà installé : le nouveau paquet s'applique sur l'original conservé (app.asar.bak)."
        } elseif ($cur -ne (Get-Sha $bak)) {
            # app.asar officiel et différent de la sauvegarde : vraie mise à jour de l'éditeur.
            Write-Warning "app.asar a été mis à jour par l'éditeur. L'ancienne sauvegarde est gardée en app.asar.bak-$stamp."
            Move-Item -LiteralPath $bak -Destination "$bak-$stamp"
            Copy-Item -LiteralPath $asar -Destination $bak
        }
    } elseif (-not $estReworked -and (Test-OriginalPropre $infoAsar)) {
        Step "Sauvegarde de l'original : app.asar.bak"
        Copy-Item -LiteralPath $asar -Destination $bak
    } else {
        $propre = Find-OriginalPropre $res
        if ($propre) {
            Step "Original officiel retrouvé : $($propre.Name) → app.asar.bak"
            Copy-Item -LiteralPath $propre.FullName -Destination $bak
        } else {
            # Aucun original intact sur le PC : seule l'app officielle le redonne (jeux et données conservés).
            if (Test-Path Env:ELECTRON_RUN_AS_NODE) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
            Installer-Base "Aucun original intact : réinstallation de Project Lightning $versionPaquet (jeux, bibliothèque et réglages conservés)"
            if ($electronNode) { $env:ELECTRON_RUN_AS_NODE = '1' }
            $AppDir = Chercher-App
            if (-not $AppDir) { throw "Project Lightning introuvable après la réinstallation." }
            $res = Join-Path $AppDir 'resources'; $asar = Join-Path $res 'app.asar'; $bak = Join-Path $res 'app.asar.bak'; $marker = Join-Path $res 'app.asar.design.sha256'
            if (-not (Test-OriginalPropre (Read-AsarInfo $asar))) { throw "L'installeur officiel n'a pas remis un app.asar d'origine : rien n'a été modifié." }
            Step "Sauvegarde de l'original : app.asar.bak"
            Copy-Item -LiteralPath $asar -Destination $bak -Force
        }
    }
    if (-not (Test-OriginalPropre (Read-AsarInfo $bak))) { throw "app.asar.bak n'est pas l'original officiel : installation annulée." }

    # ── Extraction de l'original (avec ses fichiers natifs) ────────────────
    $orig = Join-Path $work 'original'
    $tree = Join-Path $work 'app'
    New-Item -ItemType Directory -Force -Path $orig | Out-Null
    Copy-Item -LiteralPath $bak -Destination (Join-Path $orig 'app.asar')
    if (Test-Path -LiteralPath (Join-Path $res 'app.asar.unpacked')) {
        & robocopy (Join-Path $res 'app.asar.unpacked') (Join-Path $orig 'app.asar.unpacked') /E /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "Copie de app.asar.unpacked impossible ($LASTEXITCODE)." }
    }
    Step "Extraction de l'original"
    $r = Invoke-Outil 'extract' @((Join-Path $orig 'app.asar'), $tree)
    if ($r.code -ne 0) { throw "Extraction impossible (asar-tool) : $($r.texte)" }

    # ── Version de l'app ───────────────────────────────────────────────────
    $pkg = Get-Content -LiteralPath (Join-Path $tree 'package.json') -Raw | ConvertFrom-Json
    if ($pkg.version -ne $versionPaquet -and -not $Forcer) {
        Write-Warning "Cette app est en version $($pkg.version) ; le paquet a été préparé pour $versionPaquet."
        if (-not (Demander "Continuer quand même ?" $false)) { Write-Host "Annulé : rien n'a été modifié."; return }
    }

    # ── Copie des fichiers du paquet ───────────────────────────────────────
    $entries = Get-Content -LiteralPath $list -Encoding UTF8 | Where-Object { $_ -and -not $_.TrimStart().StartsWith('#') } | ForEach-Object { $_.Trim() -replace '/', '\' }
    Step ("Copie de {0} fichiers" -f $entries.Count)
    foreach ($rel in $entries) {
        $src = Join-Path $srcRoot $rel
        $dst = Join-Path (Join-Path $tree 'src') $rel
        if (-not (Test-Path -LiteralPath $src)) { throw "Fichier manquant dans le paquet : $rel" }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
        Copy-Item -LiteralPath $src -Destination $dst -Force
    }

    # ── Repack avec exactement les mêmes fichiers « unpacked » ─────────────
    Step "Repack"
    $newAsar = Join-Path $work 'app.asar'
    $r = Invoke-Outil 'pack' @($tree, $newAsar, $bak)
    Write-Host "   $($r.texte.Trim())"
    if ($r.code -ne 0) { throw "Repack refusé : l'ensemble des fichiers natifs ne correspond pas à l'original." }

    $oldUnp = Join-Path $res 'app.asar.unpacked'
    $newUnp = "$newAsar.unpacked"
    if (-not (Test-Path -LiteralPath $newUnp)) {
        Write-Host "   aucun fichier natif « unpacked » : rien à copier"
    } else {
        $sig = { param($d) Get-ChildItem -LiteralPath $d -Recurse -File | ForEach-Object { $_.FullName.Substring($d.Length) + '|' + $_.Length } | Sort-Object }
        if ((Test-Path -LiteralPath $oldUnp) -and -not (Compare-Object (& $sig $oldUnp) (& $sig $newUnp))) {
            Write-Host "   app.asar.unpacked identique : conservé tel quel"
        } else {
            & robocopy $newUnp $oldUnp /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
            if ($LASTEXITCODE -ge 8) { throw "robocopy a échoué ($LASTEXITCODE)." }
        }
    }

    Step "Installation"
    Copy-Item -LiteralPath $newAsar -Destination $asar -Force
    $sha = Get-Sha $asar
    Set-Content -LiteralPath $marker -Value $sha -Encoding ASCII
    Set-Content -LiteralPath (Join-Path $res 'app.asar.design-src.sha256') -Value $empreinte -Encoding ASCII
    # [rework] Réparation des restes de téléchargement au prochain démarrage de l'app : un drapeau,
    # seul fichier écrit dans ses données, et seulement si le dossier existe déjà (l'app le lit puis le supprime).
    $donnees = Join-Path $env:APPDATA 'project-lightning-data'
    if (Test-Path -LiteralPath $donnees -PathType Container) {
        try { Set-Content -LiteralPath (Join-Path $donnees 'nettoyage-apres-maj.flag') -Value (Get-Date -Format o) -Encoding ASCII } catch {}
    }
    Write-Host "OK : modifications appliquées (app.asar SHA-256 $sha)." -ForegroundColor Green
    Write-Host "   Retour à l'original : Desinstaller-le-design.cmd"
}
finally {
    if (Test-Path Env:ELECTRON_RUN_AS_NODE) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}

if (-not $NePasLancer) {
    $exeApp = Join-Path $AppDir 'Project Lightning.exe'
    if (Test-Path -LiteralPath $exeApp) {
        Step "Démarrage de Project Lightning"
        Start-Process -FilePath $exeApp
    }
}
