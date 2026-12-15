# Hardware release checklist

Run on a spare supported device with stock platform-tools and a fresh Windows profile. Record the OS versions, ADB version and build. Keep identifiers private.

- [ ] Doctor rejects zero, multiple and incompatible devices. Install starts the native UI on the selected device.
- [ ] Verify art, playback, volume, long titles, live lyrics and touch controls. Check Discord and Usage with test accounts. Confirm usage is off by default, refreshes without stealing focus when enabled, and works with one provider missing.
- [ ] With the companion running, power-cycle the device. Confirm one guarded session, nativeOnline true and no duplicate viewer.
- [ ] Restore the kiosk. Restart the companion without rebooting the device. Confirm the dashboard stays down until next device boot.
- [ ] With AtLogin enabled, reboot Windows. Verify the scheduled task reconnects to an already powered device.
- [ ] Run .\Observe.ps1 -Hours 8 during playback and idle. Record all gaps. Repeat over three sleep/wake cycles, noting exact sleep times. Check Windows power events and companion logs before classifying any gap. A sampling gap alone does not prove USB failure.
- [ ] Uninstall, sign out and confirm no scheduled task, shortcut or unexpected relaunch.

Release gate: record every unexpected drop, failed recovery and manual intervention. A clean build or simulated test does not count as a hardware pass.
