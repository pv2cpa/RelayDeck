const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");
const MAX_PROMPT = 1200;
function dictate(signal, listening) {
  return new Promise((resolve, reject) => {
    const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy",
      "Bypass", "-File", path.join(__dirname, "dictate.ps1")], {
      windowsHide: true, timeout: 25000, signal, stdio: ["ignore", "pipe", "ignore"]
    });
    let transcript = "";
    const lines = readline.createInterface({ input: proc.stdout });
    lines.on("line", line => {
      if (line === "LISTENING") listening();
      else if (line.startsWith("TEXT ")) transcript = line.slice(5).trim().slice(0, MAX_PROMPT);
    });
    proc.on("error", reject);
    proc.once("close", code => {
      if (code === 0 && transcript) resolve(transcript);
      else reject(new Error(code === 2 ? "silence" : "microphone"));
    });
  });
}

module.exports = { dictate };
