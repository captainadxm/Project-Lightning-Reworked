# [design] Détection des émulateurs installés, sans aucune saisie de l'utilisateur.
# Sortie : JSON { items: [ { name, exe, dir, version, source } ] }
#   • registre de désinstallation Windows (installateurs classiques)
#   • raccourcis du menu Démarrer (versions portables et lanceurs)
# Un seul processus PowerShell, ~0,3 s. Le module Node (emulators.js) complète avec
# les dossiers connus de chaque émulateur et vérifie que l'exécutable existe vraiment.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}

$patterns = [ordered]@{
    'retroarch'   = 'retroarch'
    'pcsx2'       = 'pcsx2'
    'rpcs3'       = 'rpcs3'
    'dolphin'     = 'dolphin'
    'cemu'        = 'cemu'
    'ryujinx'     = 'ryujinx'
    'yuzu'        = 'yuzu'
    'sudachi'     = 'sudachi'
    'citra'       = 'citra|azahar'
    'ppsspp'      = 'ppsspp'
    'duckstation' = 'duckstation'
    'epsxe'       = 'epsxe'
    'mgba'        = 'mgba'
    'desmume'     = 'desmume'
    'melonds'     = 'melonds'
    'snes9x'      = 'snes9x'
    'fceux'       = 'fceux'
    'project64'   = 'project64|project 64'
    'mupen64plus' = 'mupen64'
    'xemu'        = 'xemu'
    'xenia'       = 'xenia'
    'vita3k'      = 'vita3k'
    'shadps4'     = 'shadps4'
    'aethersx2'   = 'aethersx2|aether sx2'
    'mesen'       = 'mesen'
}

function Id-Emulateur([string]$texte) {
    if (-not $texte) { return $null }
    $t = $texte.ToLowerInvariant()
    foreach ($id in $patterns.Keys) {
        if ($t -match $patterns[$id]) { return $id }
    }
    return $null
}

$items = New-Object System.Collections.ArrayList
$vus = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

function Ajouter([string]$nom, [string]$exe, [string]$dir, [string]$version, [string]$source) {
    if (-not $exe) { return }
    $exe = $exe.Trim('"').Trim()
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { return }
    $cle = [IO.Path]::GetFullPath($exe)
    if (-not $vus.Add($cle)) { return }
    if (-not $dir -or -not (Test-Path -LiteralPath $dir -PathType Container)) { $dir = Split-Path -Parent $cle }
    [void]$items.Add([ordered]@{ name = $nom; exe = $cle; dir = $dir; version = $version; source = $source })
}

# ── 1. Registre de désinstallation (3 ruches) ────────────────────────────────
$ruches = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($ruche in $ruches) {
    foreach ($entree in (Get-ItemProperty $ruche -ErrorAction SilentlyContinue)) {
        if (-not $entree.DisplayName) { continue }
        $id = Id-Emulateur $entree.DisplayName
        if (-not $id) { continue }
        $dir = $entree.InstallLocation
        $exe = $null
        if ($dir -and (Test-Path -LiteralPath $dir)) {
            $candidat = Get-ChildItem -LiteralPath $dir -Filter '*.exe' -File -ErrorAction SilentlyContinue |
                Where-Object { (Id-Emulateur $_.Name) -eq $id } |
                Select-Object -First 1
            if (-not $candidat) {
                $candidat = Get-ChildItem -LiteralPath $dir -Filter '*.exe' -File -Recurse -Depth 2 -ErrorAction SilentlyContinue |
                    Where-Object { (Id-Emulateur $_.Name) -eq $id } |
                    Select-Object -First 1
            }
            if ($candidat) { $exe = $candidat.FullName }
        }
        if (-not $exe -and $entree.DisplayIcon) {
            $icone = $entree.DisplayIcon -replace ',\d+$', ''
            if ($icone -match '\.exe$') { $exe = $icone }
        }
        Ajouter $entree.DisplayName $exe $dir $entree.DisplayVersion 'registre'
    }
}

# ── 2. Raccourcis du menu Démarrer (versions portables) ──────────────────────
# [rework] + raccourcis du Bureau (utilisateur, public, OneDrive) : versions portables lancées depuis le Bureau.
$menus = @(
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    [Environment]::GetFolderPath('Desktop'),
    [Environment]::GetFolderPath('CommonDesktopDirectory'),
    (Join-Path $env:USERPROFILE 'OneDrive\Desktop')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

if ($menus.Count -gt 0) {
    try {
        $shell = New-Object -ComObject WScript.Shell
        foreach ($menu in $menus) {
            foreach ($lnk in (Get-ChildItem -LiteralPath $menu -Filter '*.lnk' -File -Recurse -Depth 3 -ErrorAction SilentlyContinue)) {
                $id = Id-Emulateur $lnk.BaseName
                if (-not $id) { continue }
                $cible = $shell.CreateShortcut($lnk.FullName).TargetPath
                if (-not $cible) { continue }
                $nom = $lnk.BaseName
                Ajouter $nom $cible (Split-Path -Parent $cible) '' 'menu-demarrer'
            }
        }
    } catch { }
}

$json = ConvertTo-Json -InputObject @{ items = @($items) } -Depth 5 -Compress
[Console]::Out.Write($json)
