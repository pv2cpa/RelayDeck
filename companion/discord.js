// Discord local RPC client for the voice panel: who's in your voice channel, who's speaking, mute/deafen.
const net = require("net");
const { readDiscordConfig, saveTokens } = require("./local-config");
const crypto = require("crypto");
const { EventEmitter } = require("events");

const SCOPES = ["rpc", "rpc.voice.read", "rpc.voice.write"];
const REDIRECT_URI = "http://localhost";
const VOICE_EVENTS = ["VOICE_STATE_CREATE", "VOICE_STATE_UPDATE", "VOICE_STATE_DELETE", "SPEAKING_START", "SPEAKING_STOP"];
const AVATAR_LIMIT = 128;
const AVATAR_MAX_BYTES = 128 * 1024;

function frame(op, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

class DiscordVoice extends EventEmitter {
  constructor(configDir) {
    super();
    this.configDir = configDir;
    this.sock = null;
    this.connecting = null;
    this.stopped = false;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.dispatchQueue = Promise.resolve();
    this.generation = 0;
    this.reconnectTimer = null;
    this.avatarCache = new Map();
    this.state = { status: "starting", channel: null, members: [], self: { mute: false, deaf: false } };
    this.channelId = null;
  }

  get config() { return readDiscordConfig(this.configDir); }

  current(generation) { return !this.stopped && this.generation === generation; }

  setStatus(status, extra = {}) {
    Object.assign(this.state, { status }, extra);
    this.emit("update", this.state);
  }

  start() {
    if (this.stopped || this.sock || this.connecting || this.reconnectTimer) return;
    const cfg = this.config;
    if (!cfg || !cfg.clientId || !cfg.clientSecret) {
      this.setStatus("needs-setup");
      this.scheduleStart(5000);
      return;
    }
    this.connect(0);
  }

  scheduleStart(delay) {
    clearTimeout(this.reconnectTimer);
    if (!this.stopped) {
      this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.start(); }, delay);
    }
  }

  disconnect() {
    this.generation++;
    this.dispatchQueue = Promise.resolve();
    const sock = this.sock;
    const connecting = this.connecting;
    this.sock = null;
    this.connecting = null;
    this.channelId = null;
    if (sock) sock.destroy();
    if (connecting) connecting.destroy();
    for (const { reject } of this.pending.values()) reject(new Error("disconnected"));
    this.pending.clear();
  }

  retry(delay = 5000) {
    if (this.stopped) return;
    this.disconnect();
    this.scheduleStart(delay);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.disconnect();
  }

  connect(i, generation = this.generation) {
    if (!this.current(generation)) return;
    if (i > 9) {
      this.setStatus("no-discord", { channel: null, members: [] });
      this.retry(5000);
      return;
    }
    const sock = net.connect(`\\\\?\\pipe\\discord-ipc-${i}`);
    this.connecting = sock;
    let advanced = false;
    const next = () => {
      if (advanced || !this.current(generation) || this.connecting !== sock) return;
      advanced = true;
      this.connecting = null;
      sock.destroy();
      this.connect(i + 1, generation);
    };
    sock.once("error", next);
    sock.setTimeout(2000, next);
    sock.once("connect", () => {
      if (advanced || !this.current(generation) || this.connecting !== sock) { sock.destroy(); return; }
      this.connecting = null;
      sock.setTimeout(0);
      sock.removeListener("error", next);
      sock.on("error", () => {});
      sock.on("close", () => { if (this.sock === sock) { this.setStatus("no-discord", { channel: null, members: [] }); this.retry(3000); } });
      sock.on("data", (d) => { if (this.sock === sock) this.onData(d); });
      this.sock = sock;
      this.buf = Buffer.alloc(0);
      const cfg = this.config;
      if (!cfg || !cfg.clientId) { this.retry(3000); return; }
      sock.write(frame(0, { v: 1, client_id: cfg.clientId }));
    });
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      // A bogus length desyncs the stream and must not buffer without bound.
      if (len < 0 || len > 1024 * 1024) {
        this.setStatus("error", { error: "Invalid Discord RPC frame length" });
        this.retry(3000);
        return;
      }
      if (this.buf.length < 8 + len) return;
      let msg;
      try {
        msg = JSON.parse(this.buf.slice(8, 8 + len).toString("utf8"));
      } catch {
        this.setStatus("error", { error: "Invalid Discord RPC message" });
        this.retry(3000);
        return;
      }
      this.buf = this.buf.slice(8 + len);
      if (op === 2) { this.setStatus("error", { error: (msg && msg.message) || "Discord closed the connection" }); this.retry(10000); return; }
      if (!msg || typeof msg !== "object") continue;
      // Replies resolve immediately: queued dispatch handlers may be
      // awaiting them, so queueing replies behind dispatches would deadlock.
      if (msg.nonce && this.pending.has(msg.nonce)) { this.resolvePending(msg); continue; }
      if (msg.cmd !== "DISPATCH") continue;
      // Dispatch handling is serialized so async work (avatar fetches,
      // channel loads) cannot reorder events arriving on the wire.
      const generation = this.generation;
      this.dispatchQueue = this.dispatchQueue
        .then(async () => {
          if (generation !== this.generation) return;
          await this.onMessage(msg);
        })
        .catch((err) => {
          if (generation !== this.generation) return;
          this.setStatus("error", { error: err.message });
          this.retry(10000);
        });
    }
  }

  resolvePending(msg) {
    if (!msg || !msg.nonce || !this.pending.has(msg.nonce)) return false;
    const { resolve, reject } = this.pending.get(msg.nonce);
    this.pending.delete(msg.nonce);
    if (msg.evt === "ERROR") reject(new Error((msg.data && msg.data.message) || "Discord RPC error"));
    else resolve(msg.data);
    return true;
  }

  async onMessage(msg) {
    if (this.resolvePending(msg)) return;
    if (!msg || typeof msg !== "object" || msg.cmd !== "DISPATCH") return;
    switch (msg.evt) {
      case "READY": return this.authenticate();
      case "VOICE_CHANNEL_SELECT": return this.loadChannel(msg.data ? msg.data.channel_id : null);
      case "VOICE_STATE_CREATE":
      case "VOICE_STATE_UPDATE": return msg.data ? this.upsertMember(msg.data) : undefined;
      case "VOICE_STATE_DELETE": {
        const id = msg.data && msg.data.user && msg.data.user.id;
        if (!id) return;
        this.state.members = this.state.members.filter((m) => m.id !== id);
        return this.emit("update", this.state);
      }
      case "SPEAKING_START":
      case "SPEAKING_STOP": {
        const m = this.state.members.find((x) => x.id === (msg.data && msg.data.user_id));
        const speaking = msg.evt === "SPEAKING_START";
        if (m && m.speaking !== speaking) {
          m.speaking = speaking;
          this.emit("update", this.state, { id: m.id, speaking });
        }
        return;
      }
      case "VOICE_SETTINGS_UPDATE":
        this.state.self = { mute: !!(msg.data && msg.data.mute), deaf: !!(msg.data && msg.data.deaf) };
        return this.emit("update", this.state);
    }
  }

  request(cmd, args = {}, evt, timeoutMs = 15000) {
    if (!this.sock || this.sock.destroyed) return Promise.reject(new Error("Discord not connected"));
    const nonce = crypto.randomUUID();
    const payload = { cmd, args, nonce };
    if (evt) payload.evt = evt;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(nonce)) reject(new Error("Discord " + cmd + " timed out"));
      }, timeoutMs);
      this.pending.set(nonce, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      try {
        this.sock.write(frame(1, payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(nonce);
        reject(err);
      }
    });
  }

  async token(params, generation = this.generation) {
    const cfg = this.config;
    if (!cfg || !cfg.clientId || !cfg.clientSecret) throw new Error("Discord is not configured");
    const body = new URLSearchParams(Object.assign({ client_id: cfg.clientId, client_secret: cfg.clientSecret }, params));
    const res = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`token exchange failed: ${json.error_description || json.error || res.status}`);
    if (!this.current(generation) || !saveTokens(this.configDir, cfg, json, params.grant_type === "refresh_token")) {
      throw new Error("Discord connection or credentials changed during authorization");
    }
    return json.access_token;
  }

  async authenticate(generation = this.generation) {
    let access = null;
    const cfg = this.config;
    const tokens = cfg && cfg.tokens;
    if (tokens && tokens.refresh_token) {
      const fresh = tokens.obtained + (tokens.expires_in - 3600) * 1000 > Date.now();
      try {
        access = fresh ? tokens.access_token : await this.token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, generation);
        if (!this.current(generation)) return;
        await this.request("AUTHENTICATE", { access_token: access });
      } catch { access = null; }
    }
    if (!this.current(generation)) return;
    if (!access) {
      this.setStatus("authorizing");
      const auth = await this.request("AUTHORIZE", { client_id: cfg.clientId, scopes: SCOPES }, undefined, 120000);
      if (!this.current(generation)) return;
      const code = auth && auth.code;
      if (!code) throw new Error("Discord authorization returned no code");
      access = await this.token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI }, generation);
      if (!this.current(generation)) return;
      await this.request("AUTHENTICATE", { access_token: access });
    }
    if (!this.current(generation)) return;
    this.setStatus("ready", { error: null });
    await this.request("SUBSCRIBE", {}, "VOICE_CHANNEL_SELECT");
    if (!this.current(generation)) return;
    await this.request("SUBSCRIBE", {}, "VOICE_SETTINGS_UPDATE");
    if (!this.current(generation)) return;
    const settings = await this.request("GET_VOICE_SETTINGS");
    if (!this.current(generation)) return;
    this.state.self = { mute: !!(settings && settings.mute), deaf: !!(settings && settings.deaf) };
    const channel = await this.request("GET_SELECTED_VOICE_CHANNEL");
    if (this.current(generation)) await this.loadChannel(channel ? channel.id : null, channel, generation);
  }

  async loadChannel(channelId, channel, generation = this.generation) {
    const previousId = this.channelId;
    if (previousId) {
      for (const evt of VOICE_EVENTS) {
        await this.request("UNSUBSCRIBE", { channel_id: previousId }, evt).catch(() => {});
        if (!this.current(generation)) return;
      }
    }
    if (!this.current(generation)) return;
    if (channelId && !channel) {
      channel = await this.request("GET_CHANNEL", { channel_id: channelId });
      if (!this.current(generation)) return;
    }
    if (!channelId || !channel) {
      this.channelId = null;
      this.state.channel = null;
      this.state.members = [];
      this.emit("update", this.state);
      return;
    }
    const guild = channel.guild_id ? await this.request("GET_GUILD", { guild_id: channel.guild_id }).catch(() => null) : null;
    if (!this.current(generation)) return;

    const members = [];
    for (const vs of channel.voice_states || []) {
      const member = await this.makeMember(vs);
      if (!this.current(generation)) return;
      if (member) members.push(member);
    }
    for (const evt of VOICE_EVENTS) {
      await this.request("SUBSCRIBE", { channel_id: channelId }, evt);
      if (!this.current(generation)) return;
    }
    this.channelId = channelId;
    this.state.channel = { name: channel.name || "Direct call", guild: guild ? guild.name : null };
    this.state.members = members;
    this.emit("update", this.state);
  }

  async avatar(user) {
    if (!/^\d{1,22}$/.test(user.id) || (user.avatar && !/^[\w-]+$/.test(user.avatar))) return null;
    const key = user.id + ":" + user.avatar;
    if (this.avatarCache.has(key)) {
      const data = this.avatarCache.get(key);
      this.avatarCache.delete(key);
      this.avatarCache.set(key, data);
      return data;
    }
    const url = user.avatar
      ? "https://cdn.discordapp.com/avatars/" + user.id + "/" + user.avatar + ".png?size=64"
      : "https://cdn.discordapp.com/embed/avatars/" + Number((BigInt(user.id) >> 22n) % 6n) + ".png";
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok || Number(res.headers.get("content-length")) > AVATAR_MAX_BYTES) return null;
      const image = Buffer.from(await res.arrayBuffer());
      if (image.length > AVATAR_MAX_BYTES) return null;
      const data = "data:image/png;base64," + image.toString("base64");
      if (this.avatarCache.size >= AVATAR_LIMIT) this.avatarCache.delete(this.avatarCache.keys().next().value);
      this.avatarCache.set(key, data);
      return data;
    } catch { return null; }
  }

  async makeMember(vs) {
    const u = vs && vs.user;
    if (!u || !u.id) return null;
    const voice = vs.voice_state || {};
    return {
      id: u.id, name: vs.nick || u.global_name || u.username,
      mute: !!(vs.mute || voice.mute || voice.self_mute),
      deaf: !!(voice.deaf || voice.self_deaf),
      speaking: false, avatar: await this.avatar(u)
    };
  }

  async upsertMember(vs) {
    if (!this.channelId) return;
    const generation = this.generation;
    const channelId = this.channelId;
    const member = await this.makeMember(vs);
    if (!member || !this.current(generation) || channelId !== this.channelId) return;
    const existing = this.state.members.find((m) => m.id === member.id);
    if (existing) Object.assign(existing, member, { speaking: existing.speaking });
    else this.state.members.push(member);
    this.emit("update", this.state);
  }

  async action(name) {
    if (this.state.status !== "ready") return;
    if (name === "mute") await this.request("SET_VOICE_SETTINGS", { mute: !this.state.self.mute });
    if (name === "deafen") await this.request("SET_VOICE_SETTINGS", { deaf: !this.state.self.deaf });
    if (name === "leave" && this.channelId) await this.request("SELECT_VOICE_CHANNEL", { channel_id: null, force: true });
  }
}

module.exports = { DiscordVoice };
