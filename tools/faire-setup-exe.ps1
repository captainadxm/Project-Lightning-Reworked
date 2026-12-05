<#
.SYNOPSIS
    Construit setup\Installer-Project-Lightning-Design.exe : un installateur unique pour un ami qui a
    déjà Project Lightning.

.DESCRIPTION
    1. régénère setup\payload depuis src\ (faire-paquet-setup.ps1) ;
    2. zippe setup.ps1 + les .cmd + payload\ ;
    3. compile setup\launcher\Program.cs avec csc.exe et embarque le zip comme ressource « payload.zip ».

    L'exe obtenu s'utilise par double-clic. Arguments possibles (transmis à setup.ps1) :
    -AppDir "D:\chemin"  -Restore  -Forcer  -NePasLancer  -Silencieux

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\faire-setup-exe.ps1
#>
[CmdletBinding()]
param([switch]$SansPaquet)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$setup = Join-Path $root 'setup'
$exe = Join-Path $setup 'Project-Lightning-Reworked-Setup.exe'
$launcher = Join-Path $setup 'launcher\Program.cs'

if (-not $SansPaquet) {
    Write-Host '-> Régénération de setup\payload' -ForegroundColor Cyan
    & (Join-Path $here 'faire-paquet-setup.ps1')
}

if (-not (Test-Path -LiteralPath $launcher)) { throw "Lanceur introuvable : $launcher" }

# ── Archive embarquée ────────────────────────────────────────────────────────
$stage = Join-Path $env:TEMP ('pl-setup-stage-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$zip = Join-Path $env:TEMP ('pl-setup-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.zip')
try {
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    foreach ($f in @('setup.ps1', 'Installer-le-design.cmd', 'Desinstaller-le-design.cmd')) {
        $src = Join-Path $setup $f
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $stage -Force }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $setup 'payload'))) { throw 'setup\payload est absent : relance sans -SansPaquet.' }
    Copy-Item -LiteralPath (Join-Path $setup 'payload') -Destination (Join-Path $stage 'payload') -Recurse -Force

    Write-Host '-> Compression du paquet' -ForegroundColor Cyan
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal -Force
    $taille = (Get-Item -LiteralPath $zip).Length
    Write-Host ("   {0:N1} Mo" -f ($taille / 1MB))

    # ── Compilation ─────────────────────────────────────────────────────────
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
    if (-not (Test-Path -LiteralPath $csc)) { throw 'csc.exe (compilateur C# de .NET Framework) introuvable.' }

    Write-Host '-> Compilation du lanceur' -ForegroundColor Cyan
    if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
    & $csc /nologo /target:winexe /optimize+ /out:$exe `
        /reference:System.Windows.Forms.dll `
        "/resource:$zip,payload.zip" `
        $launcher
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exe)) { throw "Compilation échouée (code $LASTEXITCODE)." }

    $final = (Get-Item -LiteralPath $exe).Length
    Write-Host ("OK : {0} ({1:N1} Mo)" -f $exe, ($final / 1MB)) -ForegroundColor Green
}
finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue }
}
