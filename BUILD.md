# Building Project Lightning Reworked

This repository only contains the files that differ from the official **Project Lightning 5.1.0** (in `src/`) and the scripts that turn them into the one-click installer.

## Requirements
- Windows 10 or 11 with Windows PowerShell 5.1
- .NET Framework 4.x (provides `csc.exe`, already present on Windows)
- Node.js (only to install the asar tool used by the installer)
- GitHub CLI `gh`, logged in (only to publish a release)

## Steps

1. **Clone** this repository.
2. **Get the official app**: install or download Project Lightning **5.1.0**, extract its `resources\app.asar` and put the result at `upstream-5.1.0/app-510` (so that `upstream-5.1.0/app-510/package.json` and `upstream-5.1.0/app-510/src/` exist). For example:
   ```powershell
   cd tools
   npm install
   node asar-tool.js extract "%LOCALAPPDATA%\Programs\ProjectLightningV5\resources\app.asar" ..\upstream-5.1.0\app-510
   ```
   (or `%LOCALAPPDATA%ProgramsProject Lightning
   (or `%LOCALAPPDATA%\Programs\Project Lightningesourcespp.asar`, depending on your install). This folder is ignored by git: official files are never committed.
3. **Build the payload** (only changed files + the asar tool) into `setup\payload`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\faire-paquet-setup.ps1
   ```
   It compares `src\` with `upstream-5.1.0\app-510\src\` and keeps only the files that differ or are new.
4. **Build the installer** `setup\Project-Lightning-Reworked-Setup.exe`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\faire-setup-exe.ps1
   ```
   It zips `setup.ps1`, the two `.cmd` files and `payload\`, then compiles `setup\launcher\Program.cs` with the zip embedded.
5. **Optional, publish a release**: set `repo` in `src\design-version.json` to your own `owner/name`, then
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\publier-release.ps1 -Notes "What changed"
   ```
   It bumps the version, rebuilds the installer and creates the GitHub release. Installed apps pick it up automatically (SHA-256 checked).

## Files
| Path | Role |
|---|---|
| `src/` | Changed and added files, at the same paths as in the official app |
| `setup/setup.ps1` | Installer logic: finds Project Lightning, backs up the original, repacks `app.asar`, `-Restore` puts the original back |
| `setup/launcher/Program.cs` | Small Windows launcher that unpacks and runs `setup.ps1` (becomes the `.exe`) |
| `setup/Installer-le-design.cmd`, `setup/Desinstaller-le-design.cmd` | Install / restore without the `.exe` (run from a built `setup` folder that contains `payload\`) |
| `tools/faire-paquet-setup.ps1` | Builds `setup\payload` |
| `tools/faire-setup-exe.ps1` | Builds the installer `.exe` |
| `tools/publier-release.ps1` | Publishes a GitHub release |
| `tools/asar-tool.js`, `tools/package.json` | Reads and writes `app.asar` (uses `@electron/asar`) |
