// RelayDeck PC companion: feeds media and Discord voice info to the Car Thing over USB.
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { watchCarThings } = require("./usb-track");
const { dashboardLink } = require("./dashboard-link");
const { createPersonalMuse } = require("./personal-muse");
const { WebSocketServer } = require("ws");
const { DiscordVoice } = require("./discord");
const { lookupArtistCredit } = require("./artist-credit");
const { lookupLyrics } = require("./lyrics");
const { toggleDiscordShare } = require("./discord-share");
const { saveCredentials } = require("./local-config");
const { localHost, sameSiteForm, allowDashboardUpgrade } = require("./companion-http");

const PORT = 8891;
const ADB = process.env.RELAY_ADB || "adb.exe";
const { launchDashboard } = require("./launch");
const adbEnv = { ...process.env, ADB_LIBUSB: "1" };
const CONFIG_DIR = path.join(process.env.APPDATA || os.homedir(), "RelayDeck");
fs.mkdirSync(CONFIG_DIR, { recursive: true });
const LOG = path.join(CONFIG_DIR, "companion.log");
// Capture code locations without recording exception messages or absolute paths.
process.on("uncaughtExceptionMonitor", (err, origin) => {
  try {
    const frames = String(err?.stack || "").split("\n").slice(1)
      .map(line => line.match(/([^\\/\s()]+\.[cm]?js:\d+:\d+)\)?$/)?.[1])
      .filter(Boolean).slice(0, 10);
    const code = /^[A-Z0-9_]{1,50}$/.test(err?.code) ? err.code : undefined;
    fs.appendFileSync(LOG, JSON.stringify({ time: new Date().toISOString(), origin, code, frames }) + "\n");
  } catch { /* Preserve Node's fatal exit even if the log is unavailable. */ }
});
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_WS_BUFFER = 8 * 1024 * 1024;
let stopping = false;
let stopTrack = () => {};
const children = new Set();

function trackChild(child) {
  children.add(child);
  child.once("close", () => children.delete(child));
  return child;
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(" ")}`;
  console.log(line);
  try {
    if ((fs.statSync(LOG, { throwIfNoEntry: false })?.size || 0) >= MAX_LOG_BYTES) {
      fs.renameSync(LOG, LOG + ".1");
    }
    fs.appendFileSync(LOG, line + "\n");
  } catch { /* Console output remains available when file logging fails. */ }
}

// ---------- state shared with the Car Thing ----------
const state = {
  media: { active: false },
  mediaCredit: null,
  discord: { status: "starting" },
};

const SETUP_PAGE = `<!doctype html><meta charset="utf-8"><title>RelayDeck setup</title>
<style>body{font:16px system-ui;max-width:640px;margin:40px auto;padding:0 16px;color:#222}input{width:100%;padding:10px;font:inherit;margin:6px 0 16px;box-sizing:border-box}
button{padding:12px 20px;font:inherit;background:#e62929;color:#fff;border:0;border-radius:6px;cursor:pointer}ol li{margin:6px 0}code{background:#eee;padding:2px 5px}</style>
<h1>RelayDeck: Discord voice panel</h1>
<ol><li>Open the <a href="https://discord.com/developers/applications" target="_blank">Discord Developer Portal</a> and click <b>New Application</b> (name it RelayDeck).</li>
<li>Open the <b>OAuth2</b> page. Under <b>Redirects</b>, click <b>Add Redirect</b>, enter <code>http://localhost</code>, and click <b>Save Changes</b>.</li>
<li>On the same page, copy the <b>Client ID</b>, then click <b>Reset Secret</b> and copy the <b>Client Secret</b>.</li></ol>
<form method="post" action="/setup"><label>Client ID<input name="clientId" required autocomplete="off"></label>
<label>Client Secret<input name="clientSecret" type="password" required autocomplete="off"></label><button>Save</button></form>
<p>These are stored only on this PC, in <code>%APPDATA%\\RelayDeck\\discord.json</code>.</p>`;

function handleSetup(req, res) {
  if (req.method === "GET") { res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.end(SETUP_PAGE); }
  if (req.method !== "POST") { res.writeHead(405, { Allow: "GET, POST" }); return res.end(); }
  if (!sameSiteForm(req, PORT)) { res.writeHead(403); return res.end(); }
  let body = "";
  let bodyLength = 0;
  req.on("data", (c) => {
    bodyLength += c.length;
    if (bodyLength > 10000) { req.destroy(); return; }
    body += c;
  });
  req.on("end", () => {
    const form = new URLSearchParams(body);
    const clientId = (form.get("clientId") || "").trim();
    const clientSecret = (form.get("clientSecret") || "").trim();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (!/^\d{15,22}$/.test(clientId) || clientSecret.length < 16) {
      return res.end("<p>That doesn't look right: the Client ID is a long number and the secret is about 32 characters. <a href='/setup'>Try again</a>.</p>");
    }
    try { saveCredentials(CONFIG_DIR, clientId, clientSecret); }
    catch (err) {
      log("Could not save Discord credentials:", err.code || "write failed");
      res.writeHead(500);
      return res.end("<p>Could not save Discord credentials. Check Windows file permissions and try again.</p>");
    }
    log("Discord credentials saved");
    discord.retry(0);
    res.end("<h1>Saved!</h1><p>Now check Discord: it will ask you to authorize RelayDeck. Click <b>Authorize</b>.</p>");
  });
}

const server = http.createServer((req, res) => {
  const remote = req.socket.remoteAddress || "";
  const local = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (!local || !localHost(req, PORT)) { res.writeHead(403); return res.end(); }
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.url === "/healthz") return res.end("RelayDeck");
  if (req.url === "/healthz/details") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({
      serving: !stopping, mediaHelperRunning: Boolean(helper && helper.pid && helper.exitCode === null),
      mediaBackend: helperBackend, nativeOnline: performance.now() - lastNativePing < 15000,
      adbInstalled: fs.existsSync(ADB), carThingsSeen: attached.size, discord: state.discord.status,
      dashboardOnline: performance.now() - lastDevicePing < 15000,
      musePaired: [...attached.values()].some(a => Boolean(a.chatKey)), personalMuse: chat.status()
    }));
  }
  if (req.url.split("?")[0] === "/setup") return handleSetup(req, res);
  res.writeHead(404);
  res.end();
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
server.on("upgrade", (req, socket, head) => {
  const key = req.headers["x-relaydeck-key"];
  const paired = key && [...attached.values()].some(a => a.chatKey === key);
  if (stopping || !paired || !allowDashboardUpgrade(req, PORT)) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

function sendEncoded(ws, body, bytes = Buffer.byteLength(body)) {
  if (ws.readyState !== 1) return;
  if (ws.bufferedAmount + bytes > MAX_WS_BUFFER) { ws.terminate(); return; }
  ws.send(body);
}
function send(ws, type, data = state[type]) { sendEncoded(ws, JSON.stringify({ type, data })); }
function broadcast(type, data = state[type]) {
  if (!wss.clients.size) return;
  const body = JSON.stringify({ type, data });
  const bytes = Buffer.byteLength(body);
  for (const ws of wss.clients) sendEncoded(ws, body, bytes);
}

let mediaUpdatedAt = 0;
let lastDevicePing = -Infinity;
let lastNativePing = -Infinity;
const chat = createPersonalMuse();
wss.on("connection", (ws, req) => {
  const params = new URL(req.url, "http://localhost").searchParams;
  ws.compact = params.get("compact") === "1";
  ws.carThing = params.get("device") === "carthing";
  ws.native = ws.carThing && params.get("ui") === "native";
  ws.on("error", (err) => log("dashboard socket:", err.message));
  // Both captured USB transaction errors completed an idle bulk-IN request
  // after about 2.5 s. A WebSocket control ping also elicits USB traffic back
  // from Chromium, even when the media state and the dashboard are idle.
  let lastPongAt = performance.now();
  if (ws.carThing) {
    lastDevicePing = performance.now();
    ws.once("close", code => {
      chat.leave(ws);
      if (!stopping) log(ws.native ? "Native dashboard socket closed" : "Dashboard socket closed", code, "last pong age (ms)", Math.round(performance.now() - lastPongAt));
    });
    ws.on("pong", () => { lastPongAt = performance.now(); });
    const keepalive = setInterval(() => {
      if (ws.readyState !== 1) return;
      if (performance.now() - lastPongAt > 10000) {
        clearInterval(keepalive);
        log("Car Thing dashboard did not pong within 10s; terminating socket");
        ws.terminate();
        return;
      }
      // Ping even while app data is buffered: the control frame elicits the
      // USB traffic this keepalive exists to provoke, and the pong (or its
      // absence) is this socket's liveness signal.
      try { ws.ping(); } catch (err) {
        log("dashboard ping failed:", err.message);
        clearInterval(keepalive);
        ws.terminate();
      }
    }, 1000);
    keepalive.unref();
    ws.once("close", () => clearInterval(keepalive));
  }
  if (ws.carThing) log(ws.native ? "Native dashboard connected" : "Car Thing connected");
  for (const type of Object.keys(state)) {
    const media = state.media;
    if (type === "media" && media.status === "Playing" && media.duration > 0) {
      send(ws, type, { ...media, position: Math.min(media.duration, media.position + (performance.now() - mediaUpdatedAt) / 1000) });
    } else send(ws, type);
  }
  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg) return;
    if (msg.type === "usage" && ws.native) {
      if (process.env.RELAY_USAGE !== "1") {
        return send(ws, "usage", {rows: [], status: "Enable Usage on the PC"});
      }
      if (ws.readingUsage) return;
      ws.readingUsage = true;
      return void require("./usage").readLimits().then(data => {
        if (!stopping && ws.readyState === 1) send(ws, "usage", data);
      }).catch(() => log("Provider usage unavailable")).finally(() => { ws.readingUsage = false; });
    }
    if (msg.type === "muse" && ws.carThing) {
      return void chat.handle(ws, msg, data => send(ws, "muse", data)).catch(() => log("Muse request failed"));
    }
    if (msg.type === "ping") {
      if (ws.native) lastNativePing = performance.now();
      if (ws.carThing) { lastDevicePing = performance.now(); lastPongAt = performance.now(); }
      return send(ws, "pong");
    }
    if (msg.type === "media" && ["playpause", "next", "prev"].includes(msg.action)) helperCommand(msg.action);
    if (msg.type === "volume" && ["get", "up", "down"].includes(msg.action)) helperCommand("volume:" + msg.action);
    if (msg.type === "lyrics") return void sendLyrics(ws).catch((err) => log("lyrics response:", err.message));
    if (msg.type === "discord" && msg.action === "share") return void sendVoiceShare(ws).catch((err) => {
      log("Discord sharing:", err.message);
      send(ws, "voiceShare", { status: "error" });
    });
    if (msg.type === "discord") discord.action(msg.action).catch((err) => log("discord action failed:", err.message));
  });
});

async function sendVoiceShare(ws) {
  const voice = state.discord;
  const status = voice.status === "ready" && voice.channel ? await toggleDiscordShare(CONFIG_DIR) : "no-channel";
  send(ws, "voiceShare", { status });
}

async function sendLyrics(ws) {
  const media = state.media;
  if (!media.active || !/spotify/i.test(media.app) || !media.key || !media.title || !media.artist) return;
  const result = await lookupLyrics(media);
  if (ws.readyState !== 1) return;
  send(ws, "lyrics", { key: media.key, album: media.album, ...result });
}

// ---------- WinRT media and controls, with the original helper as fallback ----------
const nativeHelper = path.join(__dirname, "..", "native", "windows", "bin", "Release",
  "net8.0-windows10.0.19041.0", "CarThing.Media.exe");
let nativeFailed = false;
let helperBackend = "starting";
let helper = null;
let helperRetry;
function startHelper() {
  if (stopping) return;
  const native = !nativeFailed && process.env.CARTHING_MEDIA !== "powershell" && fs.existsSync(nativeHelper);
  helperBackend = native ? "winrt" : "powershell";
  const current = trackChild(native
    ? spawn(nativeHelper, [], { windowsHide: true })
    : spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "pchelper.ps1")], { windowsHide: true }));
  // A missing runtime or hung WinRT startup must not leave the dashboard empty.
  const startup = native && setTimeout(() => {
    if (!stopping && current === helper) { log("WinRT media startup timed out"); current.kill(); }
  }, 15000).unref();
  helper = current;
  const lines = readline.createInterface({ input: current.stdout });
  lines.on("line", (line) => {
    if (stopping || helper !== current) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "media") { clearTimeout(startup); onMedia(msg); }
    if (msg.type === "volume") {
      state.volume = msg;
      broadcast("volume");
    }
  });
  current.stdin.on("error", (err) => { if (!stopping && err.code !== "EPIPE") log("helper input:", err.message); });
  current.stderr.on("data", (d) => log("helper:", d.toString().trim()));
  current.on("error", (err) => { if (!stopping) log("helper launch:", err.message); });
  current.once("close", (code) => {
    clearTimeout(startup);
    lines.close();
    if (helper !== current) return;
    helper = null;
    if (!stopping) {
      if (native) nativeFailed = true;
      log(helperBackend, "helper exited", code, "- restarting with PowerShell");
      helperRetry = setTimeout(startHelper, 2000);
    }
  });
}
function helperCommand(cmd) {
  if (!stopping && helper && helper.stdin.writable && !helper.stdin.destroyed) helper.stdin.write(cmd + "\n");
}

const artistCredits = new Map();
let lookupKey = null;
let lookupTimer;
let creditRequest;

function onMedia(media) {
  const previous = state.media;
  // The helper sends art on track changes, including null when a cover disappears.
  const sameTrack = media.active && media.key === previous.key && media.album === previous.album;
  const art = Object.hasOwn(media, "art") ? media.art : (sameTrack && previous.art) || null;
  state.media = { ...media, art };
  mediaUpdatedAt = performance.now();
  if (wss.clients.size) {
    if (sameTrack && art === previous.art) broadcastCompact("media", { ...media, art: undefined }, "media");
    else broadcast("media");
  }
  const eligible = media.active && /spotify/i.test(media.app) && media.title && media.artist;
  const key = eligible ? JSON.stringify([media.key, media.album]) : null;
  if (key === lookupKey) return;
  lookupKey = key;
  clearTimeout(lookupTimer);
  creditRequest?.abort();
  state.mediaCredit = null;
  broadcast("mediaCredit");
  if (!key) return;

  function publish(credit) {
    if (!credit || lookupKey !== key) return;
    state.mediaCredit = { key: media.key, album: media.album, credit };
    broadcast("mediaCredit");
  }

  if (artistCredits.has(key)) {
    publish(artistCredits.get(key));
    return;
  }
  creditRequest = new AbortController();
  const { signal } = creditRequest;
  async function fetchCredit(retry) {
    try {
      const credit = await lookupArtistCredit(media, signal);
      if (signal.aborted) return;
      if (artistCredits.size >= 128) artistCredits.delete(artistCredits.keys().next().value);
      artistCredits.set(key, credit);
      publish(credit);
    } catch (err) {
      if (signal.aborted) return;
      log("artist credit lookup:", err.message);
      if (retry && lookupKey === key) lookupTimer = setTimeout(() => fetchCredit(false), 4000);
    }
  }
  lookupTimer = setTimeout(() => fetchCredit(true), 350);
}

// ---------- Discord voice ----------
const discord = new DiscordVoice(CONFIG_DIR);
discord.on("update", (s, speaker) => {
  state.discord = s;
  if (!speaker) { broadcast("discord"); return; }
  if (!wss.clients.size) return;
  broadcastCompact("speaking", speaker, "discord");
});

function broadcastCompact(type, data, fullType) {
  let compact, full;
  for (const ws of wss.clients) {
    // Avoid serializing album covers or the entire avatar roster for a delta.
    if (ws.compact) sendEncoded(ws, compact ??= JSON.stringify({ type, data }));
    else sendEncoded(ws, full ??= JSON.stringify({ type: fullType, data: state[fullType] }));
  }
}

// ---------- USB: set up the Car Thing when it connects ----------
// The dashboard reaches this server through a device-side loopback port forwarded by ADB.
const attached = new Map();
const jobs = new Map();
const STALE_ATTACHMENT = "STALE_ATTACHMENT";

function staleAttachmentError(serial) {
  const err = new Error("Car Thing setup superseded for " + serial);
  err.name = "StaleAttachmentError";
  err.code = STALE_ATTACHMENT;
  err.staleAttachment = true;
  return err;
}
function isStaleAttachmentError(err) {
  return !!(err && (err.staleAttachment || err.code === STALE_ATTACHMENT));
}
function assertAttachmentCurrent(serial, attachment) {
  if (attachment && attached.get(serial) !== attachment) throw staleAttachmentError(serial);
}

class AdbError extends Error {
  constructor(message, details) {
    super(message, { cause: details.cause });
    this.name = "AdbError";
    this.category = details.category;
    this.code = details.code;
    this.exitCode = details.exitCode;
    this.signal = details.signal;
    this.timedOut = details.category === "timeout";
    this.stdout = details.stdout || "";
    this.stderr = details.stderr || "";
  }
}

function adbError(args, err, stdout, stderr) {
  const stdoutText = stdout ? String(stdout) : "";
  const stderrText = stderr ? String(stderr) : "";
  const detail = (stderrText || stdoutText || err.message || "").trim().replace(/\s+/g, " ").slice(-350);
  let category;
  if (err.killed || err.signal === "SIGTERM") category = "timeout";
  else if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") category = "output-limit";
  else if (typeof err.code === "string") category = "spawn";
  else if (/device[^\n]*\bnot found\b|device offline|unauthorized|no devices\/emulators found|transport[^\n]*(?:closed|error)|error: closed\b/i.test(stderrText + "\n" + (err.message || ""))) category = "device-unavailable";
  else if (typeof err.code === "number") category = "command-failed";
  else if (err.signal) category = "killed";
  else category = "unknown";
  const label = args.join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
  const status = [
    typeof err.code === "number" ? `exit ${err.code}` : null,
    typeof err.code === "string" ? err.code : null,
    err.signal ? `signal ${err.signal}` : null,
  ].filter(Boolean).join(", ");
  return new AdbError(
    `adb ${category}${status ? ` (${status})` : ""} [${label}]${detail ? ": " + detail : ""}`,
    { cause: err, category, code: err.code, exitCode: typeof err.code === "number" ? err.code : null, signal: err.signal || null, stdout: stdoutText, stderr: stderrText },
  );
}

function adb(args, timeout = 15000) {
  if (stopping) return Promise.reject(new Error("Companion is stopping"));
  return new Promise((resolve, reject) => trackChild(execFile(ADB, args, { windowsHide: true, timeout, env: adbEnv }, (err, stdout, stderr) => {
    if (!err) return resolve(stdout || "");
    reject(adbError(args, err, stdout, stderr));
  })));
}
function withAdbContext(context, err) {
  if (isStaleAttachmentError(err)) return err;
  const wrapped = new Error(`${context}: ${err.message}`, { cause: err });
  wrapped.category = err.category;
  wrapped.code = err.code;
  wrapped.exitCode = err.exitCode;
  wrapped.signal = err.signal;
  wrapped.timedOut = err.timedOut;
  wrapped.stdout = err.stdout;
  wrapped.stderr = err.stderr;
  return wrapped;
}
async function adbRequired(args, timeout, context) {
  try { return await adb(args, timeout); }
  catch (err) { throw withAdbContext(context, err); }
}
function enqueue(serial, work) {
  const previous = jobs.get(serial) || Promise.resolve();
  const job = previous.catch(() => {}).then(work);
  jobs.set(serial, job);
  const cleanup = () => { if (jobs.get(serial) === job) jobs.delete(serial); };
  job.then(cleanup, cleanup);
  return job;
}

async function openTunnel(serial, attachment) {
  assertAttachmentCurrent(serial, attachment);
  await adbRequired(["-s", serial, "reverse", "tcp:" + PORT, "tcp:" + PORT], 15000, "Could not open dashboard ADB tunnel");
  assertAttachmentCurrent(serial, attachment);
}

async function setupCarThing(serial, attachment) {
  await openTunnel(serial, attachment);
  await pairChat(serial, attachment);
  if (!attachment.chatKey) throw new Error("Device pairing unavailable");
  assertAttachmentCurrent(serial, attachment);
  await launchDashboard(serial, { adb, trackChild, log, env: adbEnv });
  assertAttachmentCurrent(serial, attachment);
  log("Car Thing ready");
}

async function pairChat(serial, attachment) {
  const cmd = [
    "set -e", "umask 077", "tmp=$(mktemp /tmp/relaydeck-key.XXXXXX)",
    'od -An -N32 -tx1 /dev/urandom | tr -d " \\n" > "$tmp"',
    'test "$(wc -c < "$tmp")" -eq 64',
    'mv "$tmp" /tmp/relaydeck-muse.key', "cat /tmp/relaydeck-muse.key"
  ];
  try {
    const key = (await adb(["-s", serial, "shell", cmd.join("\n")], 6000)).trim();
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid pairing key");
    if (attached.get(serial) === attachment) attachment.chatKey = key;
  } catch {
    if (stopping || attached.get(serial) !== attachment) return;
    throw new Error("Device pairing failed");
  }
}

let reattachTimer;
function onDevices(devices, freshStream = false) {
  if (stopping) return;
  for (const [serial, attachment] of attached) {
    if (devices.get(serial) !== attachment.transport) {
      clearTimeout(attachment.retry);
      attached.delete(serial);
      for (const ws of wss.clients) ws.terminate();
      log("Car Thing ADB transport lost", serial);
      // Limit recovery to our paired device. Never restart a shared ADB server.
      clearTimeout(reattachTimer);
      reattachTimer = setTimeout(() => {
        if (!stopping && !attached.has(serial)) {
          adb(["attach", serial], 5000).catch(err => {
            if (!stopping && !attached.has(serial)) log("Waiting for USB discovery", err.category);
          });
        }
      }, 750);
      reattachTimer.unref();
    }
  }
  for (const [serial, transport] of devices) {
    if (serial !== process.env.RELAY_SERIAL) continue;
    clearTimeout(reattachTimer);
    const existing = attached.get(serial);
    if (existing) {
      // A new daemon can reuse the old transport ID without its reverse rule.
      if (freshStream) enqueue(serial, () => openTunnel(serial, existing))
        .catch(err => { if (!isStaleAttachmentError(err)) log("Tunnel rebind:", err.message); });
      continue;
    }
    const attachment = { transport, delay: 4000 };
    attached.set(serial, attachment);
    function attempt() {
      enqueue(serial, async () => {
        assertAttachmentCurrent(serial, attachment);
        await setupCarThing(serial, attachment);
      }).catch((err) => {
        if (stopping || isStaleAttachmentError(err) || attached.get(serial) !== attachment) return;
        log("Car Thing setup:", err.message);
        attachment.retry = setTimeout(attempt, attachment.delay);
        attachment.delay = Math.min(60000, attachment.delay * 2);
      });
    }
    attempt();
  }
}

// A resume can lose the reverse listener while the same ADB transport stays attached.
const link = dashboardLink({ adb, port: PORT, log });
const tunnelProbe = setInterval(() => {
  if (stopping) return;
  if (attached.size === 1 && performance.now() - lastDevicePing < 15000) return;
  for (const [serial, attachment] of attached) {
    if (jobs.has(serial)) continue;
    const needed = () => !stopping && attached.get(serial) === attachment &&
      performance.now() - lastDevicePing >= 15000;
    enqueue(serial, () => needed() && link.check(serial, attachment, needed))
      .catch(err => { if (needed()) log("Dashboard tunnel recovery:", err.message); });
  }
}, 15000).unref();

function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(tunnelProbe);
  clearTimeout(reattachTimer);

  clearTimeout(helperRetry);
  clearTimeout(lookupTimer);
  creditRequest?.abort();
  for (const attachment of attached.values()) {
    clearTimeout(attachment.retry);
  }
  if (process.env.RELAY_USAGE === "1") require("./usage").stopUsage();
  chat.stop();
  attached.clear();
  stopTrack();
  discord.stop();
  for (const ws of wss.clients) ws.terminate();
  wss.close();
  server.close();
  for (const child of children) { try { child.kill(); } catch {} }
}
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.once(signal, stop);
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    // The listener is acquired before starting helpers, so duplicate starts cannot spawn them.
    log("Could not start companion: port", PORT, "is already in use");
  } else { log("Companion listener:", err.message); }
  process.exitCode = err.code === "EADDRINUSE" ? 98 : 99;
  stop();
});

server.listen(PORT, "127.0.0.1", () => {
  log(`RelayDeck companion listening on ${PORT}`);
  startHelper();
  if (process.env.CARTHING_OPEN_MUSE === "1") chat.open();
  discord.start();
  stopTrack = watchCarThings(async () => {

    await adb(["start-server"]);
  }, onDevices, log);
});
