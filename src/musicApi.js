// Shared artwork lookup. No API key required.
const cache = new Map();
const pending = new Map();
let queue = Promise.resolve();

function normalize(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function baseTitle(value) {
  return String(value || "").replace(/\s*[\[(][^\])]*(deluxe|remaster|anniversary|expanded|bonus|special edition)[^\])]*[\])]/gi, "")
    .replace(/\s*[-–—]\s*(deluxe|remaster|anniversary|expanded|bonus|special edition).*$/gi, "").trim();
}

async function json(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function score(artist, album, candidateArtist, candidateTitle) {
  const artistKey = v => normalize(String(v || "").trim().replace(/^the\s+/i, ""));
  const a = artistKey(artist), b = artistKey(candidateArtist);
  const t = normalize(album), u = normalize(candidateTitle);
  if (!a || !t || !b || !u) return 0;
  const exact = t === u;
  if (!exact && normalize(baseTitle(album)) !== normalize(baseTitle(candidateTitle))) return 0;
  if (a === b) return exact ? 100 : 80;
  // Joint artist credits can differ between catalogues.
  if (exact && (b.startsWith(a + "and") || b.startsWith(a + "with") ||
    (t === b && b.startsWith(a)))) return 60;
  return 0;
}

async function lookup(artist, album) {
  for (const country of ["GB", "US"]) {
    try {
      const data = await json("https://itunes.apple.com/search?entity=album&limit=50&country=" +
        country + "&term=" + encodeURIComponent(artist + " " + album));
      const matches = (data.results || []).map(item => ({
        item, rank: score(artist, album, item.artistName, item.collectionName)
      })).filter(x => x.rank && x.item.artworkUrl100).sort((a,b) => b.rank-a.rank);
      if (matches.length) return matches[0].item.artworkUrl100.replace(/100x100bb(?=\.)/, "600x600bb");
    } catch (error) { console.warn("Artwork lookup failed", error); }
  }
  try {
    const escape = value => String(value).replace(/[\\"]/g, "\\$&");
    const query = 'releasegroup:"' + escape(album) + '" AND artist:"' + escape(artist) + '"';
    const data = await json("https://musicbrainz.org/ws/2/release-group/?fmt=json&limit=25&query=" + encodeURIComponent(query));
    const matches = (data["release-groups"] || []).map(item => ({
      item, rank: score(artist, album, (item["artist-credit"] || []).map(c => (c.name || c.artist?.name || "") + (c.joinphrase || "")).join(""), item.title)
    })).filter(x => x.rank).sort((a,b) => b.rank-a.rank);
    for (const {item} of matches.slice(0,3)) {
      try {
        const art = await json("https://coverartarchive.org/release-group/" + item.id);
        const front = (art.images || []).find(image => image.front);
        if (front) return (front.thumbnails?.["500"] || front.image || "").replace(/^http:/, "https:");
      } catch (error) { console.warn("Cover Art Archive lookup failed", error); }
    }
  } catch (error) { console.warn("MusicBrainz artwork lookup failed", error); }
  return "";
}

export function fetchCoverUrl(artist, album) {
  if (!artist || !album) return Promise.resolve("");
  const key = "iamc_art_v1:" + JSON.stringify([artist, album]);
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  try {
    const stored = localStorage.getItem(key);
    if (stored) { cache.set(key, stored); return Promise.resolve(stored); }
  } catch {}
  if (pending.has(key)) return pending.get(key);
  const request = queue.then(async () => {
    const url = await lookup(artist, album);
    if (url) {
      cache.set(key, url);
      try { localStorage.setItem(key, url); } catch {}
    }
    return url;
  }).catch(error => { console.warn("Artwork unavailable", error); return ""; })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  queue = request.then(() => new Promise(resolve => setTimeout(resolve, 1100)));
  return request;
}
