<h1 align="center">RelayDeck — Spotify Car Thing mod for Windows</h1>
<p align="center"><strong>Music, synced lyrics and Discord voice controls on your Spotify Car Thing.</strong></p>
<p align="center">Windows 10/11 &nbsp; · &nbsp; Native Rust dashboard &nbsp; · &nbsp; Source beta</p>
<p align="center"><strong><a href="https://relaydeck.chill-modem.workers.dev/">Explore the website and interactive demo &#8599;</a></strong></p>

<p align="center">
  <img src="docs/screenshots/home.png" width="800" alt="RelayDeck Home in Mint with playback on the left and Discord voice controls on the right">
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> &nbsp; · &nbsp;
  <a href="#car-thing-mod-faq">FAQ</a> &nbsp; · &nbsp;
  <a href="#installation">Installation</a> &nbsp; · &nbsp;
  <a href="#build-with-ai">Build with AI</a> &nbsp; · &nbsp;
  <a href="#controls">Controls</a> &nbsp; · &nbsp;
  <a href="#troubleshooting">Troubleshooting</a> &nbsp; · &nbsp;
  <a href="#removal">Removal</a>
</p>

RelayDeck turns a Spotify Car Thing into a USB media controller for a Windows PC. Turn the dial to adjust volume, tap the cover to expand the player, or mute yourself in Discord without switching windows. The Rust dashboard runs directly on the Car Thing touchscreen using Slint. A Windows companion sends updates over USB.

> [!IMPORTANT]
> **You need an already ADB-enabled Car Thing.** RelayDeck cannot unlock or flash a factory-stock device. It runs from temporary storage and leaves the existing kiosk available as a fallback.

## Screenshots

| Media · Mint | Voice · Dusk |
| :---: | :---: |
| [![Expanded player with playback controls and full-width progress bar](docs/screenshots/media.png)](docs/screenshots/media.png) | [![Discord channel with speaker indicator and call controls](docs/screenshots/voice.png)](docs/screenshots/voice.png) |
| **Synced lyrics** | **Ambient lyrics** |
| [![Synced lyrics alongside playback controls](docs/screenshots/lyrics.png)](docs/screenshots/lyrics.png) | [![Full-screen lyrics with the current line highlighted](docs/screenshots/ambient.png)](docs/screenshots/ambient.png) |

Rendered on a Car Thing at 800 × 480 using the native UI with fictional track, lyric and voice data. Select a screenshot to see it at full size.

## Car Thing mod FAQ

### Can I use a Spotify Car Thing with my PC after the shutdown?

Yes, if the device already has ADB access and meets the [compatibility requirements](#1-check-compatibility). RelayDeck controls playback on your PC through Windows media sessions. It works with Spotify and other compatible players. The PC must be on and connected over USB.

### How do I know if my Car Thing is ready for modding?

Connect it with a USB data cable and run `adb devices -l` from Android SDK Platform-Tools. Look for your Car Thing with the status `device`. If it appears, run the [compatibility check](#2-check-the-device) before building. If the list is empty, a lit screen only confirms power. Check the cable and ADB setup first.

### Does RelayDeck replace the firmware?

No. RelayDeck starts a temporary dashboard on the device. Hold the first hardware button for two seconds to return to the existing kiosk. See [removal](#removal) to disable automatic startup on Windows.

## Installation

### 1. Check compatibility

| Component | Requirements |
| --- | --- |
| Car Thing | AArch64 kernel, Weston, Vera fonts, BusyBox, Supervisor and a running Chromium kiosk |
| USB | One connected Car Thing and a data cable. ADB must support reverse forwarding. |
| Windows | Windows 10 or 11, .NET 8 SDK and WebView2 Runtime |
| Build tools | Android SDK Platform-Tools, Python 3.10+, Node.js 22+ with npm, Rust stable via rustup and a working host linker such as Visual Studio C++ Build Tools |

Keep the project in a permanent folder. Make sure `adb.exe`, `python.exe`, `node.exe`, `npm.cmd`, `cargo.exe` and `dotnet.exe` are on your PATH. Stop other Car Thing companions using port 8891 and exit any previous native trial.

### 2. Check the device

Open PowerShell in the project folder. The doctor checks compatibility without installing anything on the device.

```powershell
rustup target add aarch64-unknown-linux-musl
.\RelayDeck.ps1 -Action Doctor
```

### 3. Build and start

```powershell
.\RelayDeck.ps1 -Action Install -TimeZone America/New_York -Theme Mint -AtLogin
```

The installer fetches dependencies, builds the dashboard and helpers, runs tests, remembers the connected device and starts the companion. With `-AtLogin`, Windows Task Scheduler runs it independently of the terminal. The initial Rust build can take several minutes. No administrator rights are required. Review downloaded scripts before allowing local execution.

| Option | What it does |
| --- | --- |
| `-Theme Mint` | Choose **Mint** or **Dusk** at build time. |
| `-TimeZone America/New_York` | Use your IANA time zone. Missing or unknown zones fall back to UTC. The clock uses the device's system time. |
| `-AtLogin` | Run in the background now and at Windows sign-in. Omit for foreground startup. |
| `-Usage` | Enable the optional AI usage reader for the paired device. Off by default. |

For subsequent manual starts, run `.\RelayDeck.ps1 -Action Start`. To build and test without hardware, run `.\RelayDeck.ps1 -Action Build`. Theme and time zone changes take effect on the next native launch after rebuilding.

## Controls

| View | What you can do |
| --- | --- |
| **Home** | Control playback, check who's speaking and adjust volume with the dial. |
| **Media** | Tap the artwork to switch between cover art and synced lyrics when available. Tap ambient lyrics to return to the player. |
| **Voice** | Mute, deafen, share your screen or leave a call. [Set up Discord locally](http://127.0.0.1:8891/setup) with your own app credentials. Test sharing in a private channel first. |
| **Usage** | Check remaining account limits and reset times. Tap the heading or press the dial to refresh. |

### AI usage setup

Add `-Usage` to the install command above. For a foreground session you can also run `.\RelayDeck.ps1 -Action Start -Usage` without changing the saved setting. The dashboard checks every 30 seconds while this tab is open. Each provider works independently.

- **Codex** uses the signed-in Codex app server. **Gemini** uses Antigravity's `agy usage --json`. Both readers expect the default per-user Windows installs.
- **Cursor** requires a separate sign-in. Run `.\RelayDeck.ps1 -Action CursorLogin` after building. Sign in through the window that opens. RelayDeck uses Cursor's dashboard usage summary, which can change without notice. It checks at most once every two minutes and drops cached results after ten minutes.
- The reader runs on a separate Windows desktop to keep background checks from taking focus. It runs as your user and has the same permissions. No T3 installation is required.

## Troubleshooting

If the Windows companion crashes, RelayDeck retries after one second. Repeated failures within a minute of startup increase the delay to 2, 4, 8 and 16 seconds before retries stop. Ctrl+C and port conflicts stop the launcher. Check `%APPDATA%\RelayDeck\supervisor.log` for exit codes and `companion.log` for JavaScript error locations. Review logs for personal information before sharing them.

Open [companion health](http://127.0.0.1:8891/healthz/details) on the PC while the companion is running.

| Symptom | What to check |
| --- | --- |
| Device missing | Check `carThingsSeen`, run `adb devices -l` and repeat the doctor check. |
| Kiosk stays visible | Check `nativeOnline` and look for `native foreground` in `/tmp/carthing.log`. The static renderer can emit a standalone libfontconfig warning. |
| Playback missing | Check `mediaHelperRunning` and confirm Windows sees an active media session. |
| Discord controls unavailable | Verify your local setup and the Discord desktop client. The share picker depends on the desktop UI. |

<details>
<summary><strong>How startup and recovery work</strong></summary>

Windows recognizes the paired serial, restores the reverse tunnel, generates a temporary key and starts a verified binary and guard in `/tmp`. After the native UI confirms a frame, keyboard focus and PC data, the guard suspends the verified Chromium parent and lets Supervisor stop it using its timeout. This avoids a Wayland shutdown crash on the development device. The guard starts Chromium again on exit or watchdog failure. Allow about 16 seconds for startup. A successful session marks the current boot so reconnecting won't override a deliberate exit or restart a crashing UI in a loop.

After a device reboot, Windows stages the dashboard again when ADB returns. Windows must be running and logged in. No boot slots, partitions or startup files on the device are changed.

</details>

<details>
<summary><strong>Privacy and local data</strong></summary>

- Track metadata can be sent to MusicBrainz and LRCLIB. Lyrics availability varies.
- Usage sends remaining percentages and reset times to the paired screen. Cursor stores its sign-in profile and usage cache under `%LOCALAPPDATA%\RelayDeck\CursorUsage`. Keep this folder private. Uninstall preserves it.
- Settings, logs, the device serial and optional Discord credentials and tokens live in `%APPDATA%\RelayDeck`. Discord secrets are local JSON. WebView2 keeps its profile under `%LOCALAPPDATA%\RelayDeck`. Keep both directories private.
- The dashboard socket requires a temporary pairing key. Use a trusted PC and device. Keep raw logs, keys, usernames and transcripts out of issue reports.

</details>

## Removal

1. Hold the first hardware button for two seconds or run `.\RelayDeck.ps1 -Action Restore` in another terminal. Wait for the kiosk to reappear.
2. If running in the foreground, press **Ctrl+C**. Run `.\RelayDeck.ps1 -Action Uninstall` to stop and remove the login task, legacy shortcut and pairing.
3. Remove the project folder and local profiles separately if no longer needed. A device reboot clears temporary files.

## Build with AI

Copy the prompt below into your coding assistant and replace the **My goal** line with the feature you want to build or the bug you want to fix.

<details>
<summary>Show the RelayDeck starter prompt</summary>

```text
Help me work on RelayDeck, the open-source Spotify Car Thing mod for Windows.
Repository: https://github.com/pv2cpa/RelayDeck
Interactive demo: https://relaydeck.chill-modem.workers.dev/

My goal: [Describe what you want to build or fix.]

Start with the current repository. Read README.md and VALIDATION.md, then inspect the files relevant to my goal. If you cannot access the repo, ask me for those files. If my goal is blank, ask what I want to change.

Project map
- native/src/main.rs is the entry point for the Rust/Slint dashboard running on the Car Thing. Design for an 800 x 480 touchscreen, physical dial and buttons, and limited memory.
- companion/ runs on Windows 10/11. Start with server.js for the PC integrations, usb-track.js for ADB detection and dashboard-link.js for the dashboard connection. Trace both sides before changing shared messages.
- RelayDeck.ps1 handles setup, builds and startup. The website is a simulation, separate from the device UI.

Constraints
- RelayDeck needs an already ADB-enabled Car Thing. Preserve USB reconnect behavior and the existing kiosk fallback. Never flash or unlock the device.
- Keep credentials, serial numbers, private logs and personal assets out of commits. Check DISTRIBUTION.md before adding dependencies or redistributing assets.

Make the smallest change that meets my goal. Explain which files are involved and why. For local testing, check prerequisites first and use .\RelayDeck.ps1 -Action Build on Windows without hardware. Ask before installing, changing startup settings or interacting with a connected device. Report what you tested, what you could not verify, and how I can check the result.
```

</details>

## Beta status

Build and simulated reconnect tests passed on the development PC. Clean installation, cold boot, overnight operation and Windows sleep/resume still need [independent hardware validation](VALIDATION.md). The companion retries attachment to the paired device after 750 ms and restores the tunnel when the ADB tracker reconnects, even if the transport ID is reused.

The development setup used a [custom ADB source patch](patches/adb-usb.patch). It retries empty USB reads after clearing the endpoint and rejects invalid packet headers before allocating memory. A malformed packet still closes the transport. This optional patch targets the android-tools 37.0.0 MinGW source tree with ADB_VLOG logging. Apply with `git apply --check` and then `git apply` from that source root using the patch path. Rebuild ADB and put it on PATH before installation. The installer does not patch or distribute ADB. USB stability with standard platform-tools is unverified. Do not rely on this dashboard for safety-critical use.

## License

RelayDeck's original code is [MIT licensed](LICENSE). Keep the copyright and permission notices with copies or substantial portions. Read the [distribution notes](DISTRIBUTION.md) for third-party terms, including Slint's embedded licensing.

RelayDeck is independent of Spotify. This source beta includes no firmware, third-party artwork, personal profiles or ADB binaries.
