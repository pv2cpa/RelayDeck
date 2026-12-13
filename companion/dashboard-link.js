// The device tracker can still report "device" while USB transfers never finish.
// A failed HTTP request alone only warrants repairing the reverse listener.
function dashboardLink({ adb, port, log, now = () => performance.now() }) {
  const lastReset = new Map();

  async function check(serial, attachment, needed) {
    const target = /^transport_id:(\d+)$/.exec(attachment.transport);
    const args = target ? ["-t", target[1]] : ["-s", serial];
    const probe = "echo SHELL_READY; wget -q -T 3 -O- http://127.0.0.1:" + port + "/healthz";
    let output;
    try {
      output = await adb([...args, "shell", probe], 6000);
    } catch (error) {
      if (!needed()) return;
      output = error.stdout || "";
      if (error.timedOut && !output.includes("SHELL_READY")) {
        // Confirm with a fresh shell independent of wget, Chromium and ADB reverse.
        if (!target || now() - (lastReset.get(serial) ?? -Infinity) < 120000) throw error;
        try {
          output = await adb([...args, "shell", "echo SHELL_READY"], 4000);
        } catch (confirm) {
          if (!needed()) return;
          if (!confirm.timedOut || (confirm.stdout || "").includes("SHELL_READY")) throw confirm;
          lastReset.set(serial, now());
          log("Dashboard silent and two USB shells timed out. Reconnecting", attachment.transport);
          await adb([...args, "reconnect"], 8000);
          return;
        }
      } else if (!output.includes("SHELL_READY")) throw error;
    }
    if (!needed() || output.trim().endsWith("RelayDeck")) return;
    if (!output.includes("SHELL_READY")) throw new Error("No shell confirmation from Car Thing");
    await adb([...args, "reverse", "tcp:" + port, "tcp:" + port], 8000);
    if (needed()) log("Restored dashboard tunnel after device health check failed", serial);
  }

  return { check };
}

module.exports = { dashboardLink };
