const { execFile } = require("node:child_process");
const path = require("node:path");

// The guard writes this volatile marker only after a real frame and PC data.
// A deliberate return or a crashed session stays down until the next boot.
async function launchDashboard(serial, { adb, trackChild, log, env, run = execFile }) {
  const probe = [
    "if [ -d /tmp/carthing.session ] || pidof carthing >/dev/null; then echo active",
    "elif [ -f /tmp/relaydeck.started ]; then echo stopped",
    "elif [ \"$(uname -m)\" = aarch64 ] && [ -S /run/wayland/wayland-0 ] && supervisorctl status chromium | grep -q RUNNING; then echo ready",
    "else echo waiting; fi"
  ].join("\n");
  const state = (await adb(["-s", serial, "shell", probe])).trim();
  if (state === "active" || state === "stopped") { log("Dashboard", state); return; }
  if (state !== "ready") throw new Error("Waiting for compatible Weston and Chromium");
  await new Promise((resolve, reject) => {
    const args = [path.join(__dirname, "../native/trial.py"), "--serial", serial, "--guarded", "--seconds", "0"];
    trackChild(run(env.RELAY_PYTHON || "python.exe", args, { env, windowsHide: true, timeout: 100000 },
      err => err ? reject(new Error("Dashboard startup failed. Check ADB and /tmp/carthing.log")) : resolve()));
  });
}
module.exports = { launchDashboard };
