# RelayDeck

Windows companion and native 800 x 480 dashboard for an **already ADB-enabled Spotify Car Thing**. Source beta, independent of Spotify. Includes media controls, synced lyrics, Discord voice controls and an optional Muse viewer. The Mint and Dusk palettes use original code-drawn artwork.

## Compatibility

Use one device with an AArch64 kernel, the existing Weston socket, Vera fonts, BusyBox utilities, Supervisor and a running Chromium kiosk. The USB connection must support ADB reverse. This project cannot unlock or flash a factory-stock device. No firmware, third-party artwork, personal profiles or ADB binaries are distributed. Do not run alongside another companion on port 8891 or a different native trial.

On Windows 10/11 install current platform-tools (adb.exe), Python 3.10+ (python.exe), Node 22+ with npm, Rust stable via rustup with a working host linker (Visual Studio C++ Build Tools for MSVC), .NET 8 SDK and WebView2 Runtime. Ensure these commands are on PATH. Use a trusted PC and device only.

## First run

Extract to a permanent directory. From PowerShell there, run:

~~~powershell
rustup target add aarch64-unknown-linux-musl
.\RelayDeck.ps1 -Action Doctor
.\RelayDeck.ps1 -Action Install -TimeZone America/New_York -Theme Mint -AtLogin
~~~

If Windows blocks scripts, review the downloaded source before allowing local execution. Doctor checks device compatibility without installing. Install downloads locked dependencies, builds the dashboard and helpers, runs tests, remembers the single connected device locally and runs the companion in the foreground. No administrator rights required. The first Rust build takes time. Omit -AtLogin to skip the current-user Startup shortcut. Choose Mint or Dusk and an IANA time zone (default UTC, also used for an unknown zone). The clock relies on the device system time.

After the first install use **.\RelayDeck.ps1 -Action Start**. To build and test without connecting hardware use **.\RelayDeck.ps1 -Action Build**. Changes to the compiled palette and zone appear on the next native launch.

## How startup works

Windows recognizes the paired serial, restores the reverse tunnel, generates a temporary key and starts a verified binary and guard in /tmp. The existing kiosk stays underneath. A successful session marks the current boot so reconnecting won't override a deliberate exit or restart a crashing UI in a loop. After a device reboot, Windows stages the dashboard again when ADB returns. Windows must be running and logged in. No boot slots, partitions or startup files on the device are changed.

## Controls and privacy

- Home shows playback and voice. Tap the cover to expand. Tap artwork to switch synced lyrics when available. Turn the dial to adjust volume. Track metadata can be sent to MusicBrainz and LRCLIB. Availability varies.
- Optional Discord setup is at http://127.0.0.1:8891/setup. Use your own app credentials. Discord RPC and the Windows share picker depend on the desktop client. Test sharing in a private channel.
- Open Muse, sign in on the PC and click Share with Car Thing. The viewer hides in the tray. Use the mint M icon to stop sharing or exit. Leaving the tab pauses capture. A new viewer needs consent again. Treat a shared device as an unlocked screen. Dictation uses the PC microphone on request.
- Settings, logs, the device serial and optional Discord credentials and tokens are under %APPDATA%\RelayDeck. Discord secrets are stored as local JSON. WebView2 keeps its own profile under %LOCALAPPDATA%\RelayDeck. Keep both directories private. The dashboard socket requires a temporary pairing key. Local processes and anyone with ADB access must be trusted.

## Troubleshooting and removal

Check http://127.0.0.1:8891/healthz/details for carThingsSeen, nativeOnline and mediaHelperRunning. If detection fails, check adb devices -l and run Doctor. If a different native trial is running, return to the kiosk first. If the screen stays on the kiosk, inspect /tmp/carthing.log over ADB. A standalone libfontconfig warning can occur with the static renderer. Look for native foreground. Never share raw logs, keys or session data.

Hold the first hardware button for two seconds or run **.\RelayDeck.ps1 -Action Restore** in another terminal. The kiosk should reappear. To stop using RelayDeck, restore the kiosk, stop the foreground companion with Ctrl+C (or sign out after removing the shortcut), then run **.\RelayDeck.ps1 -Action Uninstall**. This removes the shortcut and pairing. Remove the extracted folder and local profiles separately if no longer needed. A device reboot clears temporary files.

## Beta status

Build and simulated reconnect tests pass on the development PC. The public build still needs independent hardware validation including a clean install, cold boot, overnight operation and Windows sleep/resume. The original development setup used a customized ADB build. USB stability with standard platform-tools is unverified. See VALIDATION.md. Do not rely on this dashboard for safety-critical use.

## License

RelayDeck's original code is [MIT licensed](LICENSE). You can use, modify, share and sell it. Keep the copyright and permission notices with copies or substantial portions. Third-party licenses still apply, including Slint's terms for the combined dashboard.

## Distribution and reporting

Read [distribution notes](DISTRIBUTION.md) before redistributing a build. This is a source-only beta. For issue reports, include software versions, error categories and redacted timings. Omit device identifiers, usernames, absolute paths, transcripts and raw logs.
