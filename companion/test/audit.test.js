const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { PassThrough } = require("node:stream");
const { EventEmitter, once } = require("node:events");
const { createRequire } = require("node:module");
const { setTimeout: sleep } = require("node:timers/promises");
const { WebSocket } = require("ws");
const { localHost, sameSiteForm, allowDashboardUpgrade } = require("../companion-http");
const { readDiscordConfig, saveCredentials, saveTokens } = require("../local-config");
const { DiscordVoice } = require("../discord");
const { watchCarThings } = require("../usb-track");

function configDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relaydeck-audit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("setup and native dashboard requests respect the loopback boundary", () => {
  const req = (headers, url = "/ws") => ({ headers: { host: "127.0.0.1:8891", ...headers }, url });
  assert.equal(localHost(req({}), 8891), true);
  assert.equal(localHost(req({ host: "dashboard.invalid" }), 8891), false);
  assert.equal(sameSiteForm(req({ origin: "http://127.0.0.1:8891" }), 8891), true);
  assert.equal(sameSiteForm(req({ referer: "http://localhost:8891/setup" }), 8891), true);
  assert.equal(sameSiteForm(req({ origin: "https://other.invalid" }), 8891), false);
  const url = "/ws?device=carthing&ui=native";
  assert.equal(allowDashboardUpgrade(req({},url),8891),true);
  assert.equal(allowDashboardUpgrade(req({origin:"null"},url),8891),false);
  assert.equal(allowDashboardUpgrade(req({},"/ws"),8891),false);
});

test("Discord credential replacement drops old tokens and rejects a stale refresh", (t) => {
  const dir = configDir(t);
  saveCredentials(dir, "first", "fixture-secret");
  const original = readDiscordConfig(dir);
  assert.equal(saveTokens(dir, original, { access_token: "first-token", refresh_token: "refresh-token" }, false), true);
  saveCredentials(dir, "first", "fixture-secret");
  assert.equal(readDiscordConfig(dir).tokens.access_token, "first-token");
  assert.equal(saveTokens(dir, original, { access_token: "new-token" }, true), true);
  assert.equal(readDiscordConfig(dir).tokens.refresh_token, "refresh-token");
  saveCredentials(dir, "second", "another-fixture-secret");
  assert.equal(saveTokens(dir, original, { access_token: "late-token" }, true), false);
  assert.deepEqual(readDiscordConfig(dir), { clientId: "second", clientSecret: "another-fixture-secret" });
  assert.deepEqual(fs.readdirSync(dir), ["discord.json"]);
});

test("Discord ignores a channel response from a disconnected session", async (t) => {
  const client = new DiscordVoice(configDir(t));
  let finish;
  const requests = [];
  client.request = (cmd) => {
    requests.push(cmd);
    return new Promise((resolve) => { finish = resolve; });
  };
  const load = client.loadChannel("voice-fixture");
  client.stop();
  finish({ id: "voice-fixture", name: "Late result" });
  await load;
  assert.deepEqual(requests, ["GET_CHANNEL"]);
  assert.equal(client.state.channel, null);
  assert.deepEqual(client.state.members, []);
});

test("Discord avatar cache stays bounded and caches successful entries", async (t) => {
  const client = new DiscordVoice(configDir(t));
  const original = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; return new Response(new Uint8Array([1, 2, 3])); };
  try {
    for (let i = 1; i <= 130; i++) await client.avatar({ id: String(i) });
    assert.equal(client.avatarCache.size, 128);
    assert.equal(client.avatarCache.has("1:undefined"), false);
    await client.avatar({ id: "130" });
    assert.equal(calls, 130);
  } finally {
    global.fetch = original;
  }
});

test("ADB tracker retries stalled frames without treating a quiet completed list as disconnected", { timeout: 6000 }, async (t) => {
  const peers = new Set();
  let count = 0;
  const body = "fixture device product:spotify-car-thing transport_id:17\n";
  const frame = Buffer.byteLength(body).toString(16).padStart(4, "0") + body;
  let healthy;
  const seen = new Promise((resolve) => { healthy = resolve; });
  const listener = net.createServer((sock) => {
    peers.add(sock);
    const n = ++count;
    sock.on("close", () => peers.delete(sock));
    sock.on("error", () => {});
    sock.once("data", () => {
      if (n === 1) sock.write("OK");
      else { sock.write("OKAY" + frame.slice(0, 8)); setTimeout(() => sock.write(frame.slice(8)), 10); }
    });
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const messages = [];
  const lists = [];
  const streams = [];
  const stop = watchCarThings(async () => {}, (list, fresh) => { lists.push(list); streams.push(fresh); healthy(); }, (_, detail) => messages.push(detail),
    { port: listener.address().port, transferTimeout: 200, retryBase: 10 });
  t.after(() => {
    stop();
    for (const sock of peers) sock.destroy();
    listener.close();
  });
  await seen;
  await sleep(260);
  assert.equal(count, 2);
  assert.equal(lists.length, 1);
  assert.equal(lists[0].get("fixture"), "transport_id:17");
  assert.ok(messages.some((line) => /frame timed out/.test(line)));
  const peer = [...peers][0];
  peer.write(frame);
  for (let i=0; i<100 && lists.length<2; i++) await sleep(10);
  peer.destroy();
  for (let i=0; i<100 && lists.length<3; i++) await sleep(10);
  assert.deepEqual(streams, [true, false, true]);
  assert.equal(lists[2].get("fixture"), "transport_id:17");
  stop();
  await sleep(45);
  assert.equal(count, 3);
});

test("companion entry point serves health and a loopback dashboard; shuts down its helper", { timeout: 6000 }, async (t) => {
  const dir = configDir(t);
  const logDir = path.join(dir, "RelayDeck");
  fs.mkdirSync(logDir);
  fs.writeFileSync(path.join(logDir, "companion.log"), Buffer.alloc(2 * 1024 * 1024, 0x20));
  const entry = path.join(__dirname, "../server.js");
  const source = fs.readFileSync(entry, "utf8") + "\nprocess.pair = () => attached.set('fixture', {chatKey: 'unit-test-only'});";
  const requireEntry = createRequire(entry);
  const child = Object.assign(new EventEmitter(), {
    pid: 12345, exitCode: null, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough()
  });
  let killed = false, trackerStopped = false, server;
  child.kill = () => {
    killed = true;
    child.exitCode = 0;
    child.emit("close", 0);
  };
  const proc = Object.assign(new EventEmitter(), { env: { APPDATA: dir } });
  vm.runInNewContext(source, {
    __dirname: path.dirname(entry), process: proc, Buffer, performance, URL, URLSearchParams,
    setTimeout, clearTimeout, setInterval, clearInterval, console: { log: () => {} },
    require(name) {
      if (name === "child_process") return { spawn: () => child, execFile: () => assert.fail("No device command should run in this test") };
      if (name === "./usb-track") return { watchCarThings: () => () => { trackerStopped = true; } };
      if (name === "http") return { createServer: (handler) => {
        server = http.createServer(handler);
        const listen = server.listen.bind(server);
        server.listen = (port, host, callback) => listen(0, host, callback);
        return server;
      } };
      return requireEntry(name);
    },
  }, { filename: entry });
  let stopped = false;
  const stop = () => { if (!stopped) { stopped = true; proc.emit("SIGTERM"); } };
  t.after(stop);
  await once(server, "listening");
  const port = server.address().port;
  const req = (url) => new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: url, headers: { Host: "127.0.0.1:8891" }, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (part) => { body += part; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    request.on("error", reject);
  });
  assert.deepEqual(await req("/healthz"), { status: 200, body: "RelayDeck" });
  const details = JSON.parse((await req("/healthz/details")).body);
  assert.equal(details.mediaHelperRunning, true);
  assert.equal(details.carThingsSeen, 0);
  assert.equal((await req("/webapp/app.js")).status, 404);
  assert.ok(fs.existsSync(path.join(logDir, "companion.log.1")));
  const denied = new WebSocket("ws://127.0.0.1:" + port + "/ws?device=carthing&ui=native", {headers:{Host:"127.0.0.1:8891"}});
  const [error] = await once(denied, "error");
  assert.match(error.message,/403/);
  proc.pair();
  const sock = new WebSocket("ws://127.0.0.1:" + port + "/ws?compact=1&device=carthing&ui=native",
    { headers: { Host: "127.0.0.1:8891", "x-relaydeck-key":"unit-test-only" } });
  t.after(() => sock.terminate());
  const reply = new Promise((resolve, reject) => {
    sock.once("error", reject);
    sock.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === "pong") resolve(message);
    });
  });
  await once(sock, "open");
  sock.send(JSON.stringify({ type: "ping" }));
  assert.equal((await reply).type, "pong");
  const closed = once(server, "close");
  stop();
  await closed;
  assert.equal(killed, true);
  assert.equal(trackerStopped, true);
});
