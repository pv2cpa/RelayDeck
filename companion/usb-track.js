const net = require("net");

// ADB sends OKAY, then one length-prefixed device list per transport change.
function watchCarThings(startServer, onList, log, options = {}) {
  const port = options.port || 5037;
  const transferTimeout = options.transferTimeout || 8000;
  const retryBase = options.retryBase || 150;
  let retryDelay = retryBase;
  let retryTimer = null;
  let socket = null;
  let stopped = false;

  function retry() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, retryDelay);
    retryDelay = Math.min(4000, retryDelay * 2);
  }

  async function connect() {
    try { await startServer(); }
    catch (err) {
      if (!stopped) { log("USB discovery:", err.message); retry(); }
      return;
    }
    if (stopped) return;
    const current = socket = net.connect(port, "127.0.0.1");
    const request = "host:track-devices-l";
    let buffer = Buffer.alloc(0);
    let accepted = false;
    let firstList = true;
    let deadline;

    function waitForFrame() {
      if (deadline) return;
      deadline = setTimeout(() => current.destroy(new Error("ADB device tracking frame timed out")), transferTimeout);
    }
    function clearDeadline() {
      clearTimeout(deadline);
      deadline = null;
    }

    waitForFrame();
    current.on("connect", () => current.write(request.length.toString(16).padStart(4, "0") + request));
    current.on("data", (chunk) => {
      if (stopped || socket !== current) return;
      buffer = Buffer.concat([buffer, chunk]);
      if (!accepted) {
        if (buffer.length < 4) return;
        if (buffer.toString("ascii", 0, 4) !== "OKAY") return current.destroy(new Error("ADB rejected device tracking"));
        accepted = true;
        buffer = buffer.subarray(4);
      }
      while (buffer.length >= 4) {
        const header = buffer.toString("ascii", 0, 4);
        if (!/^[0-9a-f]{4}$/i.test(header)) return current.destroy(new Error("Invalid ADB device list"));
        const length = parseInt(header, 16);
        if (buffer.length < 4 + length) break;
        const devices = new Map();
        for (const line of buffer.toString("utf8", 4, 4 + length).split("\n")) {
          const [serial, state, ...details] = line.trim().split(/\s+/);
          if (state === "device" && details.includes("product:spotify-car-thing")) {
            devices.set(serial, details.find((s) => s.startsWith("transport_id:")) || serial);
          }
        }
        const freshStream = firstList;
        firstList = false;
        clearDeadline();
        retryDelay = retryBase;
        buffer = buffer.subarray(4 + length);
        onList(devices, freshStream);
        if (stopped) return;
      }
      // A complete, quiet stream is healthy. Only unfinished frames have a deadline.
      if (firstList || buffer.length) waitForFrame();
    });
    current.on("error", (err) => { if (!stopped) log("USB discovery:", err.message); });
    current.on("close", () => {
      clearDeadline();
      if (socket === current) socket = null;
      // Keep the last good device list until a new complete list arrives.
      retry();
    });
  }

  connect();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer);
    if (socket) socket.destroy();
  };
}

module.exports = { watchCarThings };
