# Project Lightning Reworked
*Version française : [README.fr.md](README.fr.md)*

A reworked version of **Project Lightning 5.1.0**: a new Liquid Glass interface on every page, much faster multi-source downloads, Mods and Emulators pages, recommendations, play stats, and many fixes. It installs in one click on top of the official app.

*Created by Adam.*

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

If the app is open, the installer offers to close it. Your games, your library and your settings are not touched.

---

## Downloads: multi-source

This is the biggest change. The same game is often posted on several file hosts. The app now uses **all of them at the same time**, instead of picking just one. To turn it on, check the **"Multi-source"** box when you download.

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

**During and after the download**
- The **Downloads** window is made of glass, like the rest of the app. It shows the number of connections, the total speed, the elapsed time and a remaining time that no longer jumps all over the place. When a torrent has no peers, it says so instead of showing "0 bytes".
- Extraction is faster (ZIP files are unpacked in parallel), the bar no longer goes backwards, and a stuck 7z extraction is detected.
- **Installation happens on its own**: the app runs the setup, clicks "Next" and "Install" for you (DirectX included) and picks your games folder. On a PC with 8 GB of RAM or less, it checks the option that limits memory use. The game is added to the library even if you closed the window during installation.
- If the game is large and your main drive is a hard disk, it is installed on your SSD when there is room.

---

## All the other new features

### Liquid Glass interface
- A real glass effect: the edges bend light, there is a reflection and the surface lights up under the mouse. It turns itself off on low-power PCs or if you have reduced transparency in Windows.
- A glass drop slides from one tab to another with a small bounce. You can also drag it by hand.
- The same glass everywhere: tab bar, cards, buttons, chips, search fields, panels, on every page (Home, Nexus, Library, Mods, Emulators, Instant Gaming, Tools, Settings).
- Dark, light or "System" themes, and an adjustable transparency level in **Settings › Appearance**.
- Images that are too small are shown sharper: the app asks for a larger size, or else it upscales the image cleanly.

### Navigation
- Pages get ready in the background: no more blank screen or flash when you switch tabs.
- Clicking the active tab again takes you back to the top of the page.
- A **Tools** tab groups Lightning Tools, Bypass and OnlineFix.

### Home
- The home page highlights project news, the most anticipated games, popular new releases, your list and your games.
- Each card shows its type and its release date in plain words ("Out in 3 days", "Planned for Q2"…).
- Trailers play in full screen.
- **My list**: you can follow a game even if it is not on Steam.
- Content is kept for 30 minutes. When offline, the home page shows your library.

### Nexus
- **Recommended for you**: suggestions based on your play time (Steam included), your ratings, your list and the games you dismissed. Each suggestion says why it is offered to you.
- New rows: **Pick up where you left off**, **Your backlog** and **Because you just looked at…**
- On a game's page, you can rate it from 1 to 5 stars or click "Not for me".
- **Trending** shows releases from the last 12 months, not the same old classics.
- The page shows up right away when you come back to it: it is kept for 6 hours.

### Library
- **Continue**: relaunches your last game in one click.
- **Stats**: total hours, hours this week, most played game, streak of days played.
- Sort order is remembered: recent, play time, A-Z, recently added, installed first.
- A "New" badge appears on recently added games.
- Search understands abbreviations: "gta 6" finds *Grand Theft Auto VI*.
- **Import your Steam, Epic and GOG games** that are already installed. The app only reads their files: no account, no password, nothing is changed. Games launch through their store, and a store filter is added.
- You can hide and show any game again, and give it launch options (for example `-dx12`).
- **Verify the integrity** of a game: through Steam or Epic, with the provided .md5 and .sfv files, or by comparing the game folder to a snapshot taken right after installation.
- A compatibility badge (green, yellow or red) compares your PC to the specs the game asks for.

### Mods (new page)
- Your games are detected automatically and linked to their Nexus Mods page.
- Install a mod from a .zip, .7z or .rar archive. The game's original files are backed up and put back when you remove the mod.
- Mods with a FOMOD installer are supported, step by step, with images and options.
- Mod conflicts, profiles, priority order by drag and drop, enable or disable all, update checks.
- **Discover**: browse Nexus Mods without an API key. The built-in browser installs the mod when you click "Slow download".
- The site's "Mod Manager Download" links can open in the app. This is off by default, and your old manager (Vortex, MO2) is put back if you turn the option off.

### Emulators (new page)
- 24 emulators are recognized: RetroArch, PCSX2, RPCS3, Dolphin, Cemu, Ryujinx, PPSSPP, DuckStation, Xenia, shadPS4…
- Add your retro games folder (ISO, CHD, NSP…): the games appear in **My games** and launch in the right emulator.
- A 3-step guide, plus Controllers and Folders tabs.

### Controllers
- DualShock 4 and DualSense are fully recognized, even when Steam Input hides them.
- PlayStation icons show up automatically when a Sony controller is plugged in. You can still choose in Settings.
- 17 buttons are recognized instead of 4, as well as generic controllers.
- The right stick scrolls pages, with a small vibration you can turn off.
- No more double clicks. On the home page, LB and RB switch the featured game.

### Settings
- New sections: Appearance, Compatibility, Nexus Mods and Tool updates.

### Languages
- French, English and Spanish are complete. In Arabic, Russian, German and Portuguese, text that is not translated yet shows in English instead of staying blank.
- Instant Gaming links open in the app's language.

---

## Going back to the original

Run the installer again from the command line with `-Restore`:

```powershell
.\Project-Lightning-Reworked-Setup.exe -Restore
```

The official app, backed up at install time, is put back in place.

## Updates

Reworked updates itself. Every 6 hours (and shortly after startup), it checks whether a new version has been published here. If so:
- it downloads the new version and checks its SHA-256 hash; without a valid hash, nothing is installed;
- it installs it when you close the app, or right away if you click the update banner.

Automatic updates for the official Project Lightning stay turned off, otherwise they would erase Reworked. When a new official version comes out, Reworked is updated for it here.

You can also always download the latest installer and run it again by hand.

## Note

This repository only contains the modified files. Project Lightning itself is downloaded from its official repository at install time.
