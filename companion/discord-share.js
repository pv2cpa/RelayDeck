const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const run = promisify(execFile);
const source = path.join(__dirname, "discord-share.cs");
let pending;

async function togglePicker(configDir) {
  try {
    const target = path.join(configDir, "discord-share.exe");
    const saved = await fs.stat(target).catch(() => null);
    if (!saved || saved.mtimeMs < (await fs.stat(source)).mtimeMs) {
      const framework = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
      const temporary = target + "." + process.pid + "." + Date.now() + ".tmp";
      try {
        await run(path.join(framework, "csc.exe"), [
          "/nologo", "/target:winexe", "/out:" + temporary,
          ...["UIAutomationClient", "UIAutomationTypes"].map((name) => "/reference:" + path.join(framework, "WPF", name + ".dll")),
          source,
        ], { windowsHide: true, timeout: 10000 });
        await fs.rename(temporary, target);
      } finally {
        await fs.unlink(temporary).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    }

    try {
      await run(target, [], { windowsHide: true, timeout: 5000 });
      return "opened";
    } catch (error) {
      return { 2: "manual", 3: "no-window", 4: "stopped", 5: "manual-stop" }[error.code] || "manual";
    }
  } catch (error) {
    console.error("Discord screen-share helper failed:", error);
    return "error";
  }
}

function toggleDiscordShare(configDir) {
  if (!pending) pending = togglePicker(configDir).finally(() => { pending = null; });
  return pending;
}

module.exports = { toggleDiscordShare };
