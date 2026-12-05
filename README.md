# Project Lightning Reworked
*Version française : [README.fr.md](README.fr.md)*

A reworked version of **Project Lightning 5.1.0**: a Liquid Glass interface on every page, much faster multi-source downloads, an automatic installer, Mods and Emulators pages, recommendations, accurate play stats, automatic updates and many fixes. It installs in one click on top of the official app.

*Original app by ByDraXx · Reworked by Adam*

---

## Contents
- [Installation](#installation)
- [Going back to the original](#going-back-to-the-original)
- [Updates](#updates)
- [Downloads: multi-source](#downloads-multi-source)
- [Download speed: before vs. Reworked](#download-speed-before-vs-reworked)
- [Downloads: space, steps and safety](#downloads-space-steps-and-safety)
- [After the download: installation and launch](#after-the-download-installation-and-launch)
- [Interface and pages](#interface-and-pages)
- [Source code](#source-code)

---

## Installation

1. Download **`Project-Lightning-Reworked-Setup.exe`** from the *Releases* section (on the right).
2. Double-click it. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway** (the installer is not signed).
3. A window opens and handles everything:
   - **you don't have Project Lightning**: it downloads the official installer from the project's GitHub and runs it. Click *Next* until the end;
   - **you have an older version**: it first updates it to the official 5.1.0;
   - **you have 5.1.0**: it applies Reworked right away;
   - **Reworked is already installed**: it tells you everything is up to date.
4. Project Lightning Reworked restarts.

If the app is open, the installer offers to close it.

**Your stuff is safe.** Installing, reinstalling or updating Reworked never touches your games folder, your library or your settings. The backup of the original app made the first time is kept as it is, so you can always go back.

## Going back to the original

Run the installer again from the command line with `-Restore`:

```powershell
.\Project-Lightning-Reworked-Setup.exe -Restore
```

The official app, backed up at install time, is put back in place. Your games, library and settings stay where they are.

## Updates

Reworked updates itself:
- it checks for a new version **when the app starts and then every minute**;
- it downloads the new version and checks its **SHA-256** hash; without a valid hash, nothing is installed;
- it installs it **when you close the app**, or right away if you click the update banner.

Automatic updates for the official Project Lightning stay turned off, otherwise they would erase Reworked. When a new official version comes out, Reworked is updated for it here. You can also always download the latest installer and run it again by hand.

---

## Downloads: multi-source

This is the biggest change. The same game is often posted on several file hosts. The app can now use **all of them at the same time**, instead of picking just one. To turn it on, check the **"Multi-source"** box when you download. The first time you download a game, a small tip suggests turning it on.

**How it works**
- The app first checks that every host serves the same file: same size and same SHA-256 hash on three samples (start, middle, end).
- The file is split into 4 to 8 MB chunks. Each chunk is downloaded from a different host, in parallel, so the speeds add up.
- It can use up to 8 sources and 192 connections. Each mirror's speed is measured before starting, and the fastest one gets the most work.

**When a host fails**
- If a chunk gets no data for more than 10 s, another connection takes it over.
- Each chunk is retried up to 2 times on another mirror.
- A dead source (expired link, Cloudflare block, redirect) is replaced by the others, with no error message.
- If a host replies "too many requests", the app lowers the number of connections to it and remembers this for next time.

**Your file is checked**
- Every byte written is verified. At the end, the app checks that nothing is missing and nothing overlaps.
- 8 random samples are compared across mirrors. If they don't match, the sample is downloaded again. If they still disagree, the download stops rather than giving you a broken file.
- A file is never marked "finished" unless its size is exactly the announced size.

**Pauses and drops**
- **Instant pause**: the Pause button cuts every connection in under 2 seconds, and nothing more is written to disk.
- Progress is saved every 2 seconds. After a pause, a drop or a restart, only the missing parts are requested again.

**Even with a single source, it's faster**
- A single link is downloaded over 16 to 96 parallel connections (6 for sites protected by Cloudflare). A part that is too slow gets split again on the fly.
- Multi-part archives (part01, part02…) download up to 8 at a time, with a single progress bar.

**Torrent first, hosts as backup**
- When a torrent exists, it is tried first. If nobody is sharing it after 45 s, or if it is twice as slow as the hosts, the app switches to the hosts on its own.
- Identical magnet links are grouped to find more peers. Two different editions of a game are never mixed.

**Supported hosts**
- GoFile, Buzzheavier, Rootz, MegaDB, AnkerGames and Catbox.
- New: Pixeldrain, FuckingFast and any direct link.
- Cloudflare checks are handled, as well as Buzzheavier's new domains and the GoFile token when it has expired.

**Pasted link**
- You can paste a host link, a magnet or the address of a download page. The app finds the links by itself and keeps the entry in your catalog.

## Download speed: before vs. Reworked

We measured download speed with a fair, repeatable lab test: the same 64 MB file, served by local test servers that limit each connection to 8 MB/s (like a typical file host does). Each method was run twice; the table shows the range.

| Method | Time for 64 MB | Speed | vs. before |
|---|---|---|---|
| **Before**: single connection | ~8 s | ~8 MB/s | 1× |
| **Reworked**: one host, split into 4 parallel connections | 2.2 to 2.7 s | 24 to 30 MB/s | **3 to 3.8× faster** |
| **Reworked**: multi-source, 2 mirrors at once | 1.3 to 2 s | 33 to 49 MB/s | **4.2 to 6.2× faster** |
| **Reworked**: resume after pause | 1 to 1.4 s | 47 to 64 MB/s | only the missing parts are downloaded again (37% of the file reused) |

**Honest limits**: these are lab numbers. Real speed depends on your internet connection and on how fast the hosts are that day. If your connection is already maxed out by a single host, Reworked can't go beyond it. The more mirrors a game has, the bigger the gain.

## Downloads: space, steps and safety

**Clear steps with exact sizes**
- The Downloads window shows the real step the game is in: **Downloading**, **Verifying**, **Extracting**, **Installing**, each with exact sizes (for example "12.4 GB of 58.1 GB").
- It also shows the number of connections, the total speed, the elapsed time and a remaining time that no longer jumps all over the place. When a torrent has no peers, it says so instead of showing "0 bytes".
- The window is made of glass, like the rest of the app.

**Disk space check**
- Before a download starts, the app adds up everything the game needs: the download **plus** the extraction. It shows **"Space needed"** and warns you if the drive is too small. What is already downloaded is taken into account.
- If the game is large and your main drive is a hard disk, it is installed on your SSD when there is room.

**Automatic cleanup of leftover archives**
- Older versions sometimes left archive parts behind after extraction, so a game could take twice its real size on disk.
- After an update, these leftovers are found and removed automatically, **only when 7-Zip proves that their content is fully extracted** next to them (same files, same sizes). In doubt, nothing is deleted. Game executables, .exe/.dll files and saves are never touched. Every deletion is written to `nettoyage.log`.

**"Already downloaded" detection**
- If a game's folder already contains a complete download (for example a repack that was unpacked but never installed), the app sees it and offers **Install now** (or extract) instead of downloading everything again.

**Big downloads that don't give up**
- If a host link expires during a large download (for example AnkerGames), the app asks for a fresh link and downloads only the missing parts, up to 6 tries.
- Partial files over 64 MB are always kept. A failure at 99% no longer deletes the file.
- If it still fails, the download is **paused instead of failing**, so Resume picks up where it stopped.

**Stop is safe**
- Stopping a download never deletes a game that was already installed in that folder.

## After the download: installation and launch

- **Automatic installer**: the app runs the setup, clicks "Next" and "Install" for you (DirectX included) and picks your games folder. On a PC with 8 GB of RAM or less, it checks the option that limits memory use. The game is added to the library even if you closed the window during installation.
- Extraction is faster (ZIP files are unpacked in parallel), the bar no longer goes backwards, and a stuck 7z extraction is detected.
- **Executable found on its own**: the app picks the right program to launch the game (for GTA VI, the Americas Launcher). **Browse** opens directly in the game's folder.
- **Desktop shortcut** created after installation (can be turned off in Settings).
- **Americas Launcher tuned for your PC**: the launcher's graphics settings are adjusted to your hardware automatically. It can be turned off in the game's settings window (Library). If you change a setting yourself, the app leaves it alone. The tuning is applied again after app or launcher updates.
- **OnlineFix applied automatically** after installation, only when there is an exact match for that game (same Steam ID, or exactly the same title with no other possible game). It can be turned off in Settings.

---

## Interface and pages

### Liquid Glass interface
- A real glass effect everywhere: the edges bend light, there is a reflection and the surface lights up under the mouse. It turns itself off on low-power PCs or if you have reduced transparency in Windows.
- A glass drop slides from one tab to another with a small bounce. You can also drag it by hand.
- The same glass on every page: tab bar, cards, buttons, chips, search fields, panels, windows (Home, Nexus, Library, Downloads, Mods, Emulators, Instant Gaming, Tools, Settings).
- Dark, light or "System" themes, and an adjustable transparency level in **Settings › Appearance**.
- Images that are too small are shown sharper.

### Navigation
- Pages get ready in the background: no more blank screen or flash when you switch tabs.
- Clicking the active tab again takes you back to the top of the page.
- A **Tools** tab groups Lightning Tools, Bypass and OnlineFix.

### Home
- The featured games are the **real best games of the moment**, not a fixed list.
- Each game shows an **Available** or **Installed** badge.
- The dots under the featured game are clickable and take you straight to a game.
- Project news, most anticipated games, popular new releases, your list and your games. Release dates in plain words ("Out in 3 days").
- Trailers play in full screen. **My list** lets you follow a game even if it is not on Steam. When offline, the home page shows your library.

### Nexus
- **Recommended for you**: suggestions based on your play time (Steam included), your ratings, your list and the games you dismissed. Each suggestion says why it is offered.
- New rows: **Pick up where you left off**, **Your backlog** and **Because you just looked at…**. Rate a game from 1 to 5 stars or click "Not for me".
- The page is kept for **6 hours**, so it shows up right away when you come back.
- **Login fixed**: the Nexus Mods captcha works again, and if it still fails you can log in through your browser instead.
- "Mod Manager Download" (nxm) links from the site can open in the app. This is off by default, and your old manager (Vortex, MO2) is put back if you turn it off.

### Library
- **Stats**: total hours, hours this week, most played game, streak of days played. **Continue** relaunches your last game in one click.
- **Accurate play time**: time when the PC is asleep or shut down is not counted, and a launcher left open with the game closed does not add hours.
- **Import your Steam, Epic and GOG games** that are already installed. The app only reads their files: no account, no password, nothing is changed.
- **Verify the integrity** of a game: through Steam or Epic, with the provided .md5 and .sfv files, or by comparing the folder to a snapshot taken right after installation.
- A **compatibility badge** (green, yellow or red) compares your PC to the specs the game asks for.
- A **"New"** badge appears on recently added games. Sort order is remembered. Search understands abbreviations ("gta 6" finds *Grand Theft Auto VI*). Hide and show games, add launch options (for example `-dx12`).
- The game settings window works again (Media and Danger tabs were empty).

### Mods (new page)
- Your games are detected and linked to their Nexus Mods page.
- Install a mod from a .zip, .7z or .rar archive. The game's original files are backed up and put back when you remove the mod.
- **FOMOD** installers are supported, step by step, with images and options.
- **Conflicts**, **profiles**, priority order by drag and drop, enable or disable all, update checks.
- **Discover**: browse Nexus Mods without an API key.

### Emulators (new page)
- 24 emulators are recognized: RetroArch, PCSX2, RPCS3, Dolphin, Cemu, Ryujinx, PPSSPP, DuckStation, Xenia, shadPS4…
- Add your own retro games folder (ISO, CHD, NSP…): the games appear in **My games** and launch in the right emulator.
- **No ROMs or BIOS files are provided.** The page only links to the official websites of the emulators.

### Controllers
- DualShock 4 and DualSense are fully recognized, even when Steam Input hides them. PlayStation icons show up automatically.
- 17 buttons are recognized instead of 4, as well as generic controllers.
- The right stick scrolls pages. Stick drift is detected and compensated automatically.
- No more double clicks. On the home page, LB and RB switch the featured game.

### Settings
- New sections: Appearance, Compatibility, Nexus Mods, Library (desktop shortcut, automatic OnlineFix) and Tool updates.

### Languages
- French, English and Spanish are complete. In Arabic, Russian, German and Portuguese, text that is not translated yet shows in English instead of staying blank.
- Instant Gaming links open in the app's language.

---

## Source code

The [`src/`](src/) folder contains **only the files that were changed or added** compared to the official Project Lightning 5.1.0, at the same paths. Unchanged official files are not redistributed. Changed code is marked with `// [rework]` comments.

The build scripts are in [`setup/`](setup/) and [`tools/`](tools/). See [BUILD.md](BUILD.md) to build the installer yourself.

At install time, Project Lightning itself is downloaded from its official repository.

---

*Original app by ByDraXx · Reworked by Adam*
