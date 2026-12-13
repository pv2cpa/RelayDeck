function normalize(value) {
  return (value || "").normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function quoted(value) {
  return '"' + value.replace(/[\\"]/g, "\\$&") + '"';
}

// Spotify lists collaborations as "A, B" (or "A & B" / "A feat. B"),
// while MusicBrainz credits each artist separately. Match on the
// individual credited names; a band name containing a comma still
// matches via the whole-name check.
const ARTIST_SEPARATORS = /\s*,\s*|\s+&\s+|\s+(?:feat\.?|ft\.?|featuring|with)\s+/i;

function artistParts(value) {
  return (value || "").split(ARTIST_SEPARATORS).map((part) => normalize(part)).filter(Boolean);
}

function recordingMatchesArtist(recording, wholeName, parts) {
  const credits = recording["artist-credit"] || [];
  const names = credits.flatMap((credit) => [credit && credit.name, credit && credit.artist && credit.artist.name])
    .map((name) => normalize(name)).filter(Boolean);
  if (!names.length) return false;
  if (names.includes(wholeName)) return true;
  const first = credits[0] || {};
  const firstNames = [first.name, first.artist && first.artist.name].map((name) => normalize(name));
  if (parts.length && firstNames.includes(parts[0])) return true;
  const nameSet = new Set(names);
  return parts.length > 1 && parts.every((part) => nameSet.has(part));
}

const { setTimeout: sleep } = require("node:timers/promises");
let nextSearch = 0;
let backoff = 15000;

async function lookupArtistCredit(media, signal) {
  async function search(artist) {
    // Pace every request, including fallback artist searches and rapid track skips.
    while (Date.now() < nextSearch) await sleep(nextSearch - Date.now(), undefined, { signal });
    signal?.throwIfAborted();
    nextSearch = Date.now() + 1100;
    const url = new URL("https://musicbrainz.org/ws/2/recording");
    const query = "recording:" + quoted(media.title) + " AND artist:" + quoted(artist);
    url.search = new URLSearchParams({ query, fmt: "json", limit: "25" });
    const response = await fetch(url, {
      headers: { "User-Agent": "RelayDeck-Companion/1.0" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      if (response.status === 503 || response.status === 429) {
        const retry = response.headers.get("retry-after");
        const wait = Number(retry) * 1000 || Date.parse(retry) - Date.now() || 0;
        nextSearch = Date.now() + Math.max(wait, backoff);
        backoff = Math.min(backoff * 2, 300000);
      }
      await response.body?.cancel();
      throw new Error("MusicBrainz returned HTTP " + response.status);
    }
    backoff = 15000;
    const data = await response.json();
    return (data && data.recordings) || [];
  }

  const wholeName = normalize(media.artist);
  const parts = artistParts(media.artist);
  const matchesFor = (recordings) => (recordings || []).filter((recording) =>
    normalize(recording.title) === normalize(media.title) &&
    recordingMatchesArtist(recording, wholeName, parts));

  let matches = matchesFor(await search(media.artist));
  if (!matches.length && parts.length > 1) {
    // MusicBrainz may not find "A, B" as one artist phrase; retry with
    // the main artist, respecting its one-request-per-second limit.
    const mainArtist = (media.artist || "").split(ARTIST_SEPARATORS).map((part) => part.trim()).filter(Boolean)[0];
    if (mainArtist) {
      matches = matchesFor(await search(mainArtist));
    }
  }
  const album = normalize(media.album);
  const albumMatches = matches.filter((recording) => album &&
    recording.releases?.some((release) => normalize(release.title) === album));
  const durationMatches = (albumMatches.length ? albumMatches : matches).filter((recording) =>
    recording.length > 0 && Math.abs(recording.length - media.duration * 1000) <= 3000);
  const candidates = durationMatches.length ? durationMatches : albumMatches;
  const credits = new Set(candidates.map((recording) =>
    recording["artist-credit"].map((artist) => artist.name + (artist.joinphrase || "")).join("")));
  if (credits.size !== 1) return null;
  const [credit] = credits;
  return candidates.some((recording) => recording["artist-credit"].length > 1) ? credit : null;
}

module.exports = { lookupArtistCredit };
