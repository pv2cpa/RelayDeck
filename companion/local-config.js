const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");

function readDiscordConfig(dir) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, "discord.json"), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function writeDiscordConfig(dir, config) {
  const dest = path.join(dir, "discord.json");
  const temp = path.join(dir, ".discord-" + randomUUID() + ".tmp");
  try {
    fs.writeFileSync(temp, JSON.stringify(config, null, 2), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, dest);
  } finally {
    try { fs.unlinkSync(temp); } catch (err) { if (err.code !== "ENOENT") throw err; }
  }
}

function sameCredentials(a, b) {
  return !!(a && b && a.clientId === b.clientId && a.clientSecret === b.clientSecret);
}

function saveCredentials(dir, clientId, clientSecret) {
  const next = { clientId, clientSecret };
  const current = readDiscordConfig(dir);
  writeDiscordConfig(dir, sameCredentials(current, next) ? { ...current, ...next } : next);
}

function saveTokens(dir, credentials, tokens, preserveRefresh) {
  const cfg = readDiscordConfig(dir);
  if (!sameCredentials(cfg, credentials)) return false;
  const previous = preserveRefresh ? cfg.tokens : null;
  const refreshToken = tokens.refresh_token || (previous && previous.refresh_token);
  cfg.tokens = { ...tokens, ...(refreshToken ? { refresh_token: refreshToken } : {}), obtained: Date.now() };
  writeDiscordConfig(dir, cfg);
  return true;
}

module.exports = { readDiscordConfig, saveCredentials, saveTokens };
