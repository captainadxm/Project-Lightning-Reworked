<#
.SYNOPSIS
    Régénère setup\payload : les fichiers modifiés de Project Lightning + l'outil asar, prêts à être publiés.

.DESCRIPTION
    Source : la racine du dépôt (son dossier src\ contient seulement les fichiers modifiés ou ajoutés).
    Dans le dossier de travail local, -Source peut pointer vers une copie complète de l'app modifiée.
    Référence : upstream-5.1.0\app-510\ (la 5.1.0 officielle, extraite sans modification).
    Le paquet contient seulement les fichiers de src\ qui diffèrent de la référence (ou qui n'y existent pas) :
    aucun fichier de l'éditeur n'est redistribué tel quel.
#>
[CmdletBinding()]
param(
    [string]$SetupRoot,
    [string]$Source,
    [string]$Reference
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
if (-not $SetupRoot) { $SetupRoot = Join-Path $root 'setup' }
if (-not $Source) { $Source = $root }
if (-not $Reference) { $Reference = Join-Path $root 'upstream-5.1.0\app-510' }
$payload = Join-Path $SetupRoot 'payload'

foreach ($d in @($Source, $Reference)) { if (-not (Test-Path -LiteralPath (Join-Path $d 'src'))) { throw "Dossier src introuvable : $d" } }
$verRef = (Get-Content -Raw (Join-Path $Reference 'package.json') | ConvertFrom-Json).version
$pkgSrc = Join-Path $Source 'package.json'
if (Test-Path -LiteralPath $pkgSrc) { $verSrc = (Get-Content -Raw $pkgSrc | ConvertFrom-Json).version }
else { $verSrc = (Get-Content -Raw (Join-Path $Source 'src\design-version.json') | ConvertFrom-Json).base }   # dépôt : la version visée est le champ base
if ($verSrc -ne $verRef) { throw "Versions différentes : source $verSrc, référence $verRef" }

# Aucun marqueur de conflit ne doit partir dans le paquet
$conflits = Get-ChildItem -LiteralPath (Join-Path $Source 'src') -Recurse -File -Include *.js, *.css, *.html, *.json |
    Select-String -Pattern '^(<<<<<<<|>>>>>>>) ' -List
if ($conflits) { throw ("Marqueurs de conflit restants :`n" + ($conflits.Path -join "`n")) }

$srcRoot = (Resolve-Path (Join-Path $Source 'src')).Path
$refRoot = (Resolve-Path (Join-Path $Reference 'src')).Path
$entries = New-Object System.Collections.Generic.List[string]
Get-ChildItem -LiteralPath $srcRoot -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($srcRoot.Length + 1)
    $ref = Join-Path $refRoot $rel
    if (-not (Test-Path -LiteralPath $ref) -or (Get-FileHash -LiteralPath $_.FullName).Hash -ne (Get-FileHash -LiteralPath $ref).Hash) {
        $entries.Add(($rel -replace '\\', '/'))
    }
}
if (-not $entries.Count) { throw 'Aucune différence avec la référence : rien à empaqueter.' }

if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $payload 'src') | Out-Null
foreach ($rel in $entries) {
    $dst = Join-Path (Join-Path $payload 'src') ($rel -replace '/', '\')
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
    Copy-Item -LiteralPath (Join-Path $srcRoot ($rel -replace '/', '\')) -Destination $dst -Force
}
Copy-Item -LiteralPath (Join-Path $here 'asar-tool.js') -Destination $payload -Force
if (Test-Path -LiteralPath (Join-Path $here 'node_modules')) {
    Copy-Item -LiteralPath (Join-Path $here 'node_modules') -Destination (Join-Path $payload 'node_modules') -Recurse -Force
}
Set-Content -LiteralPath (Join-Path $payload 'files.txt') -Value ($entries -join "`r`n") -Encoding UTF8
Set-Content -LiteralPath (Join-Path $payload 'version.txt') -Value $verSrc -Encoding ASCII

$taille = (Get-ChildItem -LiteralPath $payload -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ("OK : {0} fichiers pour Project Lightning {1} ({2:N1} Mo) -> {3}" -f $entries.Count, $verSrc, ($taille / 1MB), $payload) -ForegroundColor Green
