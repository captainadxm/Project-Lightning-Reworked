<#
.SYNOPSIS
    Publie une nouvelle version du design sur GitHub : les apps installées la récupèrent toutes seules.

.DESCRIPTION
    1. monte la version dans src\design-version.json (patch par défaut) ;
    2. reconstruit l'installeur (faire-setup-exe.ps1) et le copie dans release\ ;
    3. crée la Release GitHub (gh CLI) avec l'exe en pièce jointe et « base: <version de Project Lightning> »
       dans les notes. GitHub calcule l'empreinte SHA-256 de la pièce jointe : l'app la vérifie avant d'installer.

    Les apps vérifient toutes les 6 h (et 45 s après le démarrage), téléchargent, puis installent à la fermeture.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\publier-release.ps1 -Notes "Recommandations, manette"
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\publier-release.ps1 -Niveau minor -Notes "..."
#>
[CmdletBinding()]
param(
    [ValidateSet('patch', 'minor', 'major')][string]$Niveau = 'patch',
    [string]$Notes = '',
    [switch]$Brouillon
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$verFile = Join-Path $root 'src\design-version.json'
$info = Get-Content -Raw $verFile | ConvertFrom-Json
if (-not $info.repo) { throw "Renseigne d'abord le dépôt GitHub dans $verFile (champ repo : propriétaire/nom)." }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'gh (GitHub CLI) introuvable : https://cli.github.com' }

$p = @($info.version.Split('.') | ForEach-Object { [int]$_ }) + @(0, 0, 0)   # au moins 3 nombres
# parenthèses obligatoires : sans elles « , » passe avant « + » et ajoute un 4e nombre (1.1.0 -> 1.1.0.1)
switch ($Niveau) { 'major' { $p = @(($p[0] + 1), 0, 0) } 'minor' { $p = @($p[0], ($p[1] + 1), 0) } default { $p = @($p[0], $p[1], ($p[2] + 1)) } }
$nouvelle = ($p -join '.')
$info.version = $nouvelle
[IO.File]::WriteAllText($verFile, ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))   # UTF-8 sans BOM
Write-Host "-> Version $nouvelle (base $($info.base))" -ForegroundColor Cyan

& (Join-Path $here 'faire-setup-exe.ps1')
$exe = Join-Path $root 'setup\Project-Lightning-Reworked-Setup.exe'
New-Item -ItemType Directory -Force (Join-Path $root 'release') | Out-Null
Copy-Item $exe (Join-Path $root 'release\Project-Lightning-Reworked-Setup.exe') -Force

$corps = "base: $($info.base)`n`n$Notes"
$args = @('release', 'create', "v$nouvelle", $exe, '--repo', $info.repo, '--title', "Project Lightning Reworked $nouvelle", '--notes', $corps)
if ($Brouillon) { $args += '--draft' }
& gh @args
if ($LASTEXITCODE -ne 0) { throw 'gh release create a échoué' }
Write-Host "OK : v$nouvelle publiée sur $($info.repo)" -ForegroundColor Green
