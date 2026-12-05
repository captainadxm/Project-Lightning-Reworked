# [design] Inventaire des jeux installés sur la machine.
# Sortie : un seul objet JSON en UTF-8 sur stdout. Aucun accès réseau.
# • steam : appmanifest_*.acf de toutes les bibliothèques (libraryfolders.vdf).
# • epic  : LauncherInstalled.dat + manifeste .egstore pour le nom d'affichage.
# • gog   : clés de registre GOG Galaxy.
# • otros  : entrées de désinstallation Windows (EA, Ubisoft, Battle.net, standalone…).
# Les doublons sont éliminés côté JavaScript ; ici on collecte large et vite.

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$steam = New-Object System.Collections.ArrayList
$epic  = New-Object System.Collections.ArrayList
$gog   = New-Object System.Collections.ArrayList
$otros = New-Object System.Collections.ArrayList

# ───────────── Steam ─────────────
$roots = @{}
$sp = (Get-ItemProperty -Path 'HKCU:\Software\Valve\Steam').SteamPath
if ($sp) { $roots[($sp -replace '/', '\')] = $true }
foreach ($c in @("${env:ProgramFiles(x86)}\Steam", "$env:ProgramFiles\Steam", "C:\Steam", "D:\Steam")) {
    if ($c -and (Test-Path $c)) { $roots[$c] = $true }
}
$libs = @{}
foreach ($r in @($roots.Keys)) {
    $libs[$r] = $true
    $vdf = Join-Path $r 'steamapps\libraryfolders.vdf'
    if (Test-Path $vdf) {
        $t = Get-Content $vdf -Raw
        foreach ($m in [regex]::Matches($t, '"path"\s+"([^"]+)"')) {
            $libs[($m.Groups[1].Value -replace '\\\\', '\')] = $true
        }
    }
}
foreach ($l in @($libs.Keys)) {
    $dir = Join-Path $l 'steamapps'
    if (-not (Test-Path $dir)) { continue }
    foreach ($f in Get-ChildItem $dir -Filter 'appmanifest_*.acf') {
        $t = Get-Content $f.FullName -Raw
        $appid = [regex]::Match($t, '"appid"\s+"(\d+)"').Groups[1].Value
        $name  = [regex]::Match($t, '"name"\s+"([^"]*)"').Groups[1].Value
        $inst  = [regex]::Match($t, '"installdir"\s+"([^"]*)"').Groups[1].Value
        if (-not $name -or -not $inst) { continue }
        $carpeta = Join-Path (Join-Path $dir 'common') $inst
        if (Test-Path $carpeta) {
            [void]$steam.Add([pscustomobject]@{ appId = $appid; nombre = $name; carpeta = $carpeta })
        }
    }
}

# ───────────── Epic Games ─────────────
$li = Join-Path $env:ProgramData 'Epic\UnrealEngineLauncher\LauncherInstalled.dat'
if (Test-Path $li) {
    try {
        $j = Get-Content $li -Raw | ConvertFrom-Json
        foreach ($i in @($j.InstallationList)) {
            if (-not $i.InstallLocation -or -not (Test-Path $i.InstallLocation)) { continue }
            $nom = $i.AppDisplayName
            if (-not $nom) {
                $eg = Join-Path $i.InstallLocation '.egstore'
                if (Test-Path $eg) {
                    foreach ($mf in Get-ChildItem $eg -Include '*.item', '*.mmanifest' -Recurse -ErrorAction SilentlyContinue) {
                        $t = Get-Content $mf.FullName -Raw
                        $m = [regex]::Match($t, '"DisplayName"\s*:\s*"([^"]+)"')
                        if ($m.Success) { $nom = $m.Groups[1].Value; break }
                    }
                }
            }
            if (-not $nom) { $nom = Split-Path $i.InstallLocation -Leaf }
            [void]$epic.Add([pscustomobject]@{ nombre = $nom; appName = $i.AppName; carpeta = $i.InstallLocation })
        }
    } catch {}
}

# ───────────── GOG ─────────────
foreach ($k in @('HKLM:\SOFTWARE\WOW6432Node\GOG.com\Games', 'HKLM:\SOFTWARE\GOG.com\Games')) {
    foreach ($sub in Get-ChildItem $k -ErrorAction SilentlyContinue) {
        $p = Get-ItemProperty $sub.PSPath -ErrorAction SilentlyContinue
        if ($p.path -and (Test-Path $p.path)) {
            [void]$gog.Add([pscustomobject]@{ nombre = $p.gameName; carpeta = $p.path; id = $p.gameID })
        }
    }
}

# ───────────── Installés hors launchers ─────────────
$exclure = 'Update|Hotfix|Redistributable|Runtime|Driver|SDK|Toolkit|Benchmark|Visual C\+\+|DirectX|\.NET|Crash|Anti-Cheat|Easy Anti|VC_redist|Platform|Launcher$|Service'
$racines = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
)
foreach ($r in $racines) {
    foreach ($sub in Get-ChildItem $r -ErrorAction SilentlyContinue) {
        $p = Get-ItemProperty $sub.PSPath -ErrorAction SilentlyContinue
        if (-not $p -or -not $p.DisplayName) { continue }
        if ($p.SystemComponent -eq 1) { continue }
        if ($p.DisplayName -match $exclure) { continue }
        $loc = $p.InstallLocation
        if (-not $loc) { continue }
        $loc = $loc.TrimEnd('\').TrimEnd('/')
        if (-not (Test-Path $loc)) { continue }
        [void]$otros.Add([pscustomobject]@{ nombre = $p.DisplayName; carpeta = $loc })
    }
}

$salida = [pscustomobject]@{
    steam = @($steam)
    epic  = @($epic)
    gog   = @($gog)
    otros = @($otros)
}
[Console]::Out.Write(($salida | ConvertTo-Json -Depth 4 -Compress))
