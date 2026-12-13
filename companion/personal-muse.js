"use strict";
const { spawn } = require("node:child_process");
const { join } = require("node:path");
const readline = require("node:readline");
const { dictate } = require("./muse");

const exe = join(__dirname, "../native/muse-window/bin/Release/net8.0-windows/CarThing.Muse.exe");

// The viewer owns the sign-in. Only direct device input and display frames
// cross these pipes. Never log either, or put them in the public state snapshot.
function createPersonalMuse(launch = spawn, listen = dictate) {
  let process, client, mic, epoch = -1, ready = false, pending = false;
  const post = data => client?.send(data);
  function write(command) {
    if (!process?.stdin.writable || process.stdin.destroyed) return;
    process.stdin.write(JSON.stringify(command) + "\n");
  }
  function cancel() {
    const old = mic;
    mic = null;
    old?.abort();
  }
  function invalidate() {
    cancel();
    ready = false;
    pending = false;
    epoch = -1;
  }
  function open() {
    if (process) return;
    const child = launch(exe, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: false });
    process = child;
    const lines = readline.createInterface({ input: child.stdout });
    const failed = () => {
      if (process !== child) return;
      process = null;
      lines.close();
      invalidate();
      post({ phase: "closed" });
    };
    child.once("close", failed);
    child.once("error", failed);
    child.stdin.on("error", failed);
    lines.on("line", line => {
      if (child !== process || !client) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.kind === "state" && event.connected) {
        if (event.epoch !== epoch || !event.shared) invalidate();
        epoch = event.epoch;
        ready = event.shared === true;
        post({ phase: ready ? "idle" : "private", epoch });
      } else if (ready && event.epoch === epoch) {
        if (event.kind === "view" && !pending && typeof event.frame === "string" &&
            event.frame.length < 540000 && Number.isSafeInteger(event.rev)) {
          pending = true;
          post({ phase: "frame", epoch, rev: event.rev, frame: "data:image/jpeg;base64," + event.frame });
        } else if (event.kind === "inserted") {
          post({ phase: "idle", epoch, lastId: event.id });
        }
      }
    });
  }
  function leave(socket) {
    if (client?.socket !== socket) return;
    write({ action: "leave" });
    invalidate();
    client = null;
  }
  async function handle(socket, msg, send) {
    const action = msg.action;
    if (action === "join") {
      if (client) leave(client.socket);
      client = { socket, send };
      post({ phase: "opening-window" });
      open();
      write({ action: "join" });
      return;
    }
    if (socket !== client?.socket) return;
    if (action === "leave") return leave(socket);
    if (action === "show") {
      if (!process) { open(); write({ action: "join" }); }
      write({ action });
      return;
    }
    if (!ready || msg.epoch !== epoch) return;
    if (action === "ack") {
      pending = false;
      write({ action, epoch, rev: msg.rev });
      return;
    }
    if (action === "cancel") { cancel(); return post({ phase: "idle", epoch }); }
    if (mic) return;
    if (action === "listen") {
      const controller = mic = new AbortController();
      post({ phase: "opening", epoch });
      try {
        const transcript = await listen(controller.signal, () => {
          if (mic === controller) post({ phase: "listening", epoch });
        });
        if (mic === controller) post({ phase: "idle", epoch, transcript });
      } catch {
        if (mic === controller) post({ phase: "idle", epoch, error: "microphone" });
      } finally { if (mic === controller) mic = null; }
    } else if (action === "tap" && Number.isInteger(msg.x) && msg.x >= 0 && msg.x < 800 &&
              Number.isInteger(msg.y) && msg.y >= 0 && msg.y < 352 && Number.isSafeInteger(msg.rev)) {
      write({ action, epoch, x: msg.x, y: msg.y, rev: msg.rev });
    } else if (action === "wheel" && Number.isInteger(msg.delta) && Math.abs(msg.delta) <= 5) {
      write({ action, epoch, delta: msg.delta });
    } else if (action === "insert" && typeof msg.text === "string" && msg.text.trim() &&
               msg.text.length <= 1200 && typeof msg.id === "string" && /^\d{1,24}$/.test(msg.id)) {
      write({ action, epoch, text: msg.text.replace(/[\u0000-\u001f\u007f]/g, " "), id: msg.id });
    }
  }
  return { open, handle, leave, status: () => ({ window: !!process, sharing: ready, attached: !!client }),
    stop() { invalidate(); client = null; process?.stdin.end(); }
  };
}
module.exports = { createPersonalMuse };
