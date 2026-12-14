const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function supervise(script = path.join(__dirname, "server.js")) {
  const dir = path.join(process.env.APPDATA || os.homedir(), "RelayDeck");
  const file = path.join(dir, "supervisor.log");
  let stopping = false, pending, failures = 0, child;

  function record(message) {
    const line = new Date().toISOString() + " " + message;
    console.error(line);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.statSync(file, { throwIfNoEntry: false })?.size >= 262144) {
        fs.renameSync(file, file + ".1");
      }
      fs.appendFileSync(file, line + "\n");
    } catch { /* Logging must not prevent recovery. */ }
  }

  // Console events reach both processes. Let the companion clean up its helpers.
  for (const signal of ["SIGINT", "SIGBREAK", "SIGTERM"]) {
    process.once(signal, () => {
      stopping = true;
      clearTimeout(pending);
      if (signal === "SIGTERM") child?.kill();
    });
  }

  function start() {
    const started = performance.now();
    child = spawn(process.execPath, [script], { stdio: "inherit" });
    child.once("error", err => record("Launch error " + err.code));
    child.once("close", (code, signal) => {
      const uptime = Math.round(performance.now() - started);
      child = null;
      record("Companion exit code=" + code + " signal=" + signal + " uptimeMs=" + uptime);
      if (stopping || code === 0 || code === 0xc000013a || signal === "SIGINT") return;
      if (code === 98 || code === 99) {
        process.exitCode = code;
        return;
      }
      if (uptime >= 60000) failures = 0;
      if (++failures > 5) {
        record("Repeated startup failures. Check companion.log before restarting.");
        process.exitCode = 1;
        return;
      }
      const delay = 1000 * 2 ** (failures - 1);
      record("Restarting in " + delay + " ms");
      pending = setTimeout(start, delay);
    });
  }
  start();
}
if (require.main === module) supervise();
module.exports = { supervise };
