const cache = new Map();
let queue = Promise.resolve();
let nextRequestAt = 0;

function parseLrc(lrc) {
  const lines = [];
  for (const row of (lrc || "").split(/\r?\n/)) {
    const stamps = [...row.matchAll(/^\s*(?:\[\d+:[0-5]\d(?:[.:]\d{1,3})?\])+/g)];
    if (!stamps.length) continue;
    const prefix = stamps[0][0];
    const text = row.slice(prefix.length).trim();
    for (const [, minutes, seconds, fraction] of prefix.matchAll(/\[(\d+):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)) {
      lines.push({ at: Number(minutes) * 60 + Number(seconds) + Number("0." + (fraction || "0")), text });
    }
  }
  return lines.sort((a, b) => a.at - b.at);
}

const MAX_RETRY_DELAY_MS = 15000;
const MAX_PACING_WAIT_MS = 30000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Retry-After is either delta-seconds or an HTTP-date; Number() alone
// turns the date form (and "0") into the wrong delay.
function retryAfterMs(response) {
  const raw = response.headers && response.headers.get && (
    response.headers.get("Retry-After") ?? response.headers.get("retry-after"));
  if (raw !== null && raw !== undefined && raw !== "") {
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }
  return null;
}

async function requestLyrics(endpoint, params) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = nextRequestAt - Date.now();
    if (wait > MAX_PACING_WAIT_MS) throw new Error("Lyrics provider is rate limited");
    if (wait > 0) await sleep(wait);

    const url = new URL("https://lrclib.net/api/" + endpoint);
    url.search = new URLSearchParams(params);
    nextRequestAt = Date.now() + 350;
    const response = await fetch(url, {
      headers: { "User-Agent": "RelayDeck-Companion/1.0 (http://localhost:8891/)" },
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 404) return null;
    if (response.status === 429 || response.status === 503) {
      const parsed = retryAfterMs(response);
      const delay = Math.min(parsed ?? 1000 * (attempt + 1), MAX_RETRY_DELAY_MS) + Math.random() * 250;
      nextRequestAt = Date.now() + delay;
      try { await (response.body && response.body.cancel && response.body.cancel()); } catch {}
      if (attempt < 2) { await sleep(delay); continue; }
      // Attempts exhausted: fall through and throw, leaving nextRequestAt
      // as the cooldown the next caller paces against.
    }
    if (!response.ok) throw new Error("Lyrics provider returned " + response.status);
    return response.json();
  }
}

function normalize(value) {
  return (value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Spotify lists collaborations as "A, B"; providers variously write
// "A feat. B", "A/B", or just the main artist. Compare credited-artist
// sets instead of requiring the whole string to match.
const ARTIST_SEPARATORS = /\s*[,/]\s*|\s+&\s+|\s+(?:feat\.?|ft\.?|featuring|with)\s+/i;

function artistParts(value) {
  return (value || "").split(ARTIST_SEPARATORS).map((part) => normalize(part)).filter(Boolean);
}

function artistMatches(candidateArtist, wantedArtist) {
  if (!normalize(wantedArtist)) return false;
  if (normalize(candidateArtist) === normalize(wantedArtist)) return true;
  const wanted = artistParts(wantedArtist);
  const candidate = artistParts(candidateArtist);
  if (!wanted.length || !candidate.length) return false;
  const wantedSet = new Set(wanted);
  const candidateSet = new Set(candidate);
  if (wantedSet.size === candidateSet.size && wanted.every((part) => candidateSet.has(part))) return true;
  const subsetEitherWay = wanted.every((part) => candidateSet.has(part)) ||
    candidate.every((part) => wantedSet.has(part));
  return wanted[0] === candidate[0] && subsetEitherWay;
}

async function fetchLyrics(media) {
  const query = { track_name: media.title, artist_name: media.artist };
  const signature = { ...query };
  if (media.album) signature.album_name = media.album;
  const duration = Math.round(media.duration);
  if (duration >= 1 && duration <= 3600) signature.duration = duration;
  let record = await requestLyrics("get", signature);
  if (!record && signature.duration) {
    const title = normalize(media.title);
    const album = normalize(media.album);
    const difference = (candidate) => Math.abs(candidate.duration - media.duration);
    const records = await requestLyrics("search", query);
    const matches = (records || []).filter((candidate) => candidate.syncedLyrics &&
      normalize(candidate.trackName) === title && artistMatches(candidate.artistName, media.artist) &&
      difference(candidate) <= 4);
    const matchingAlbum = matches.filter((candidate) => normalize(candidate.albumName) === album);
    record = (matchingAlbum.length ? matchingAlbum : matches).sort((a, b) => difference(a) - difference(b))[0];
  }
  if (!record) return { status: "missing" };
  if (record.instrumental) return { status: "instrumental" };
  const lines = parseLrc(record.syncedLyrics);
  return lines.some((line) => line.text) ? { status: "ready", lines } : { status: "missing" };
}

function lookupLyrics(media) {
  const key = JSON.stringify([media.key, media.album, Math.round(media.duration)]);
  if (cache.has(key)) return cache.get(key);
  const result = queue.then(() => fetchLyrics(media)).catch(() => ({ status: "unavailable" }));
  queue = result;
  if (cache.size >= 64) cache.delete(cache.keys().next().value);
  cache.set(key, result);
  result.then(({ status }) => {
    if (status === "unavailable" && cache.get(key) === result) cache.delete(key);
  });
  return result;
}

module.exports = { lookupLyrics };
