
import { useEffect, useMemo, useState } from "react";
import { auth, db } from "./firebase";
import {
  collection,
  doc,
  onSnapshot,
  query,
  orderBy,
  setDoc,
  serverTimestamp,
} from "firebase/firestore";

const PARTICIPANTS = {
  "scottcee01@googlemail.com": "Scott",
  "scottcee01@gmail.com": "Scott",
  "mattdhodges@outlook.com": "Matt",
  "matthodges@outlook.com": "Matt",
  "davews1621@gmail.com": "Dave",
  "jfield1968@gmail.com": "John",
  Scott: "Scott",
  Matt: "Matt",
  Dave: "Dave",
  John: "John",
};

function displayName(value) {
  if (!value) return "Unknown";

  const clean = String(value).trim();
  const lower = clean.toLowerCase();

  return PARTICIPANTS[clean] || PARTICIPANTS[lower] || clean;
}

function formatLondonDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const d = parts.find((p) => p.type === "day")?.value;

  return `${y}-${m}-${d}`;
}

function toDateKeyFromTimestamp(ts) {
  if (!ts?.toDate) return "";
  return formatLondonDateKey(ts.toDate());
}

/* ==========================================
   TRACK LISTING ENGINE
   iTunes + MusicBrainz fallback
========================================== */

function normalise(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

function cleanAlbumTitle(value) {
  return String(value || "")
    .replace(
      /\s*[\[(][^\])]*(deluxe|remaster|anniversary|expanded|bonus|special edition)[^\])]*[\])]/gi,
      ""
    )
    .replace(
      /\s*[-–—]\s*(deluxe|remaster|anniversary|expanded|bonus|special edition).*$/gi,
      ""
    )
    .trim();
}

async function fetchJson(url) {
  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, 12000);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchTracksFromITunes(artist, album) {
  const term = encodeURIComponent(`${artist} ${album}`);

  const searchUrl =
    `https://itunes.apple.com/search?term=${term}` +
    "&entity=album&country=GB&limit=25";

  const data = await fetchJson(searchUrl);

  const results = Array.isArray(data.results)
    ? data.results
    : [];

  const targetArtist = normalise(artist);
  const targetAlbum = normalise(album);
  const targetCleanAlbum = normalise(cleanAlbumTitle(album));

  const candidates = results
    .map((item) => {
      const artistMatch =
        normalise(item.artistName) === targetArtist;

      const exactAlbumMatch =
        normalise(item.collectionName) === targetAlbum;

      const cleanAlbumMatch =
        normalise(cleanAlbumTitle(item.collectionName)) ===
        targetCleanAlbum;

      let score = 0;

      if (artistMatch) score += 100;
      if (exactAlbumMatch) score += 100;
      else if (cleanAlbumMatch) score += 60;

      return {
        item,
        score,
        valid:
          artistMatch &&
          (exactAlbumMatch || cleanAlbumMatch),
      };
    })
    .filter((result) => result.valid)
    .sort((a, b) => b.score - a.score);

  if (!candidates.length) return [];

  const collectionId = candidates[0].item.collectionId;

  if (!collectionId) return [];

  const lookupUrl =
    `https://itunes.apple.com/lookup?id=${collectionId}` +
    "&entity=song&country=GB&limit=200";

  const lookupData = await fetchJson(lookupUrl);

  return (lookupData.results || [])
    .filter(
      (item) =>
        item.wrapperType === "track" &&
        item.kind === "song" &&
        item.trackName &&
        String(item.collectionId) === String(collectionId)
    )
    .sort((a, b) => {
      const discDifference =
        (a.discNumber || 1) - (b.discNumber || 1);

      if (discDifference !== 0) return discDifference;

      return (a.trackNumber || 0) - (b.trackNumber || 0);
    })
    .map((item) => item.trackName.trim())
    .filter(Boolean);
}

function escapeMusicBrainz(value) {
  return String(value || "").replace(
    /[\\"]/g,
    "\\$&"
  );
}

async function fetchTracksFromMusicBrainz(artist, album) {
  const searchQuery = encodeURIComponent(
    `release:"${escapeMusicBrainz(album)}" AND artist:"${escapeMusicBrainz(artist)}"`
  );

  const searchUrl =
    `https://musicbrainz.org/ws/2/release/?query=${searchQuery}` +
    "&fmt=json&limit=25";

  const data = await fetchJson(searchUrl);

  const releases = Array.isArray(data.releases)
    ? data.releases
    : [];

  const targetArtist = normalise(artist);
  const targetAlbum = normalise(album);
  const targetCleanAlbum = normalise(cleanAlbumTitle(album));

  const candidates = releases
    .map((release) => {
      const releaseArtist = (release["artist-credit"] || [])
        .map(
          (credit) =>
            (credit.name || credit.artist?.name || "") +
            (credit.joinphrase || "")
        )
        .join("");

      const artistMatch =
        normalise(releaseArtist) === targetArtist;

      const exactAlbumMatch =
        normalise(release.title) === targetAlbum;

      const cleanAlbumMatch =
        normalise(cleanAlbumTitle(release.title)) ===
        targetCleanAlbum;

      let score = 0;

      if (artistMatch) score += 100;
      if (exactAlbumMatch) score += 100;
      else if (cleanAlbumMatch) score += 60;

      if (release.status === "Official") score += 10;
      if (release.country === "GB") score += 5;

      return {
        release,
        score,
        valid:
          artistMatch &&
          (exactAlbumMatch || cleanAlbumMatch),
      };
    })
    .filter((result) => result.valid)
    .sort((a, b) => b.score - a.score);

  if (!candidates.length) return [];

  const releaseId = candidates[0].release.id;

  // Respect MusicBrainz request rate limits.
  await new Promise((resolve) => setTimeout(resolve, 1100));

  const lookupUrl =
    `https://musicbrainz.org/ws/2/release/${releaseId}` +
    "?inc=recordings&fmt=json";

  const release = await fetchJson(lookupUrl);

  return (release.media || [])
    .slice()
    .sort(
      (a, b) => (a.position || 0) - (b.position || 0)
    )
    .flatMap((medium) =>
      (medium.tracks || [])
        .slice()
        .sort(
          (a, b) => (a.position || 0) - (b.position || 0)
        )
        .map(
          (track) =>
            track.title || track.recording?.title || ""
        )
    )
    .filter(Boolean);
}

function trackCacheKey(artist, album) {
  return (
    "iamc_tracks_v1_" +
    encodeURIComponent(
      String(artist || "").toLowerCase().trim() +
        "::" +
        String(album || "").toLowerCase().trim()
    )
  );
}

function getCachedTracks(artist, album) {
  try {
    const raw = localStorage.getItem(
      trackCacheKey(artist, album)
    );

    if (!raw) return null;

    const parsed = JSON.parse(raw);

    if (
      Array.isArray(parsed.tracks) &&
      parsed.tracks.length > 0
    ) {
      return parsed;
    }

    return null;
  } catch {
    return null;
  }
}

function cacheTracks(artist, album, result) {
  try {
    localStorage.setItem(
      trackCacheKey(artist, album),
      JSON.stringify(result)
    );
  } catch {
    // Storage failure should not prevent tracks displaying.
  }
}

// Queue requests to avoid simultaneous MusicBrainz calls.
let trackRequestQueue = Promise.resolve();

function fetchTracks(artist, album) {
  const request = trackRequestQueue.then(() =>
    retrieveTracks(artist, album)
  );

  trackRequestQueue = request.catch(() => {});

  return request;
}

async function retrieveTracks(artist, album) {
  const cached = getCachedTracks(artist, album);

  if (cached) return cached;

  const errors = [];

  try {
    const tracks = await fetchTracksFromITunes(artist, album);

    if (tracks.length > 0) {
      const result = {
        tracks,
        source: "iTunes",
      };

      cacheTracks(artist, album, result);
      return result;
    }
  } catch (error) {
    errors.push("iTunes");
    console.warn("iTunes lookup failed:", error);
  }

  try {
    const tracks = await fetchTracksFromMusicBrainz(
      artist,
      album
    );

    if (tracks.length > 0) {
      const result = {
        tracks,
        source: "MusicBrainz",
      };

      cacheTracks(artist, album, result);
      return result;
    }
  } catch (error) {
    errors.push("MusicBrainz");
    console.warn("MusicBrainz lookup failed:", error);
  }

  if (errors.length > 0) {
    throw new Error(
      "Track lookup unsuccessful. " +
        errors.join(" and ") +
        " could not be reached or returned an error."
    );
  }

  return {
    tracks: [],
    source: "",
  };
}

/* ==========================================
   MAIN ALBUM LIST
========================================== */

export default function AlbumListNew() {
  const [user, setUser] = useState(null);

  const [albums, setAlbums] = useState([]);
  const [ratingsByAlbum, setRatingsByAlbum] = useState({});
  const [allRatings, setAllRatings] = useState([]);

  const [ratingsDraft, setRatingsDraft] = useState({});
  const [feedback, setFeedback] = useState({});

  const [minRating, setMinRating] = useState(0);
  const [nominators, setNominators] = useState([]);
  const [selectedNominator, setSelectedNominator] =
    useState("All");
  const [sortOrder, setSortOrder] = useState("newest");
  const [showUnratedOnly, setShowUnratedOnly] =
    useState(false);

  const [expanded, setExpanded] = useState({});
  const [tracksByAlbum, setTracksByAlbum] = useState({});
  const [trackStatus, setTrackStatus] = useState({});

  const todayKey = useMemo(
    () => formatLondonDateKey(),
    []
  );

  useEffect(() => {
    const unsub = auth.onAuthStateChanged((u) =>
      setUser(u)
    );

    return () => unsub();
  }, []);

  useEffect(() => {
    const qAlbums = query(
      collection(db, "albums"),
      orderBy("nominationDate", "desc")
    );

    const unsub = onSnapshot(qAlbums, (snapshot) => {
      const data = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));

      const uniqueNominators = Array.from(
        new Set(data.map((a) => a.nominatedBy))
      ).filter(Boolean);

      setAlbums(data);
      setNominators(uniqueNominators);
    });

    return () => unsub();
  }, []);

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, "ratings"),
      (snapshot) => {
        const map = {};
        const all = [];
        const myDrafts = {};

        snapshot.forEach((d) => {
          const r = d.data();

          all.push({
            id: d.id,
            ...r,
          });

          const { albumId, score } = r;

          if (!albumId) return;

          if (!map[albumId]) map[albumId] = [];

          map[albumId].push(Number(score));

          if (user?.uid && r.userId === user.uid) {
            myDrafts[albumId] = Number(score);
          }
        });

        const avg = {};

        Object.keys(map).forEach((albumId) => {
          const scores = map[albumId];

          const validScores = scores.filter(
            (s) => !Number.isNaN(s)
          );

          if (validScores.length === 0) return;

          const average =
            validScores.reduce((s, v) => s + v, 0) /
            validScores.length;

          avg[albumId] = average.toFixed(1);
        });

        setAllRatings(all);
        setRatingsByAlbum(avg);

        setRatingsDraft((prev) => ({
          ...prev,
          ...myDrafts,
        }));
      }
    );

    return () => unsub();
  }, [user?.uid]);

  const myRatedAlbumIds = useMemo(() => {
    if (!user?.uid) return new Set();

    return new Set(
      allRatings
        .filter((r) => r.userId === user.uid)
        .map((r) => r.albumId)
        .filter(Boolean)
    );
  }, [allRatings, user?.uid]);

  const unratedAlbums = useMemo(() => {
    if (!user?.uid) return [];

    return albums.filter(
      (album) => !myRatedAlbumIds.has(album.id)
    );
  }, [albums, myRatedAlbumIds, user?.uid]);

  async function handleRate(albumId, value) {
    const currentUser = auth.currentUser;

    if (!currentUser || !value) return;

    const userId = currentUser.uid;
    const userEmail = currentUser.email;

    const comment =
      prompt(
        "Optional: Leave a short comment about this album"
      ) || "";

    setRatingsDraft((prev) => ({
      ...prev,
      [albumId]: value,
    }));

    try {
      const ratingId = `${userId}_${albumId}`;
      const ref = doc(db, "ratings", ratingId);

      await setDoc(ref, {
        albumId,
        userId,
        userEmail,
        score: Number(value),
        comment,
        timestamp: serverTimestamp(),
      });

      setFeedback((prev) => ({
        ...prev,
        [albumId]: "Rating saved ✓",
      }));

      setTimeout(() => {
        setFeedback((prev) => ({
          ...prev,
          [albumId]: "",
        }));
      }, 2000);
    } catch (e) {
      console.error("Rating error:", e?.message || e);

      setFeedback((prev) => ({
        ...prev,
        [albumId]: "Failed to save rating",
      }));

      setTimeout(() => {
        setFeedback((prev) => ({
          ...prev,
          [albumId]: "",
        }));
      }, 2500);
    }
  }

  async function loadAlbumTracks(album) {
    if (trackStatus[album.id] === "loading") return;

    setTrackStatus((prev) => ({
      ...prev,
      [album.id]: "loading",
    }));

    try {
      const result = await fetchTracks(
        album.artist,
        album.title
      );

      setTracksByAlbum((prev) => ({
        ...prev,
        [album.id]: result,
      }));

      setTrackStatus((prev) => ({
        ...prev,
        [album.id]: result.tracks.length
          ? "success"
          : "empty",
      }));
    } catch (error) {
      console.error("Track listing error:", error);

      setTrackStatus((prev) => ({
        ...prev,
        [album.id]: "error",
      }));
    }
  }

  function toggleExpand(album) {
    const next = !expanded[album.id];

    setExpanded((prev) => ({
      ...prev,
      [album.id]: next,
    }));

    if (
      next &&
      !tracksByAlbum[album.id]?.tracks?.length &&
      trackStatus[album.id] !== "loading"
    ) {
      loadAlbumTracks(album);
    }
  }

  const filteredAndSorted = albums
    .filter((a) => {
      const avg = ratingsByAlbum[a.id];

      return (
        avg === undefined || Number(avg) >= minRating
      );
    })
    .filter((a) =>
      selectedNominator === "All"
        ? true
        : a.nominatedBy === selectedNominator
    )
    .filter((a) => {
      if (!showUnratedOnly) return true;
      if (!user?.uid) return true;

      return !myRatedAlbumIds.has(a.id);
    })
    .sort((a, b) => {
      if (sortOrder === "rating") {
        const avgA = parseFloat(
          ratingsByAlbum[a.id] || "0"
        );

        const avgB = parseFloat(
          ratingsByAlbum[b.id] || "0"
        );

        return avgB - avgA;
      }

      const da =
        a.nominationDate?.toDate?.() || new Date(0);

      const dbb =
        b.nominationDate?.toDate?.() || new Date(0);

      return dbb - da;
    });

  return (
    <div style={{ marginTop: "1rem" }}>
      <h2 style={{ marginBottom: 8 }}>
        Historic Nominations
      </h2>

      {user ? (
        <div
          className="albumCard"
          style={{ marginBottom: 12 }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div>
              <strong>Albums still to rate</strong>

              <p
                className="smallNote"
                style={{ margin: "4px 0 0 0" }}
              >
                You have{" "}
                <strong>{unratedAlbums.length}</strong>{" "}
                {unratedAlbums.length === 1
                  ? "album"
                  : "albums"}{" "}
                still to rate.
              </p>
            </div>

            <button
              className="expandBtn"
              type="button"
              onClick={() =>
                setShowUnratedOnly((prev) => !prev)
              }
            >
              {showUnratedOnly
                ? "Show all albums"
                : "Show unrated only"}
            </button>
          </div>
        </div>
      ) : null}

      <div className="controlsRow">
        <div className="controlItem">
          <label>Min Avg Rating</label>

          <select
            value={minRating}
            onChange={(e) =>
              setMinRating(Number(e.target.value))
            }
          >
            {[0, 5, 6, 7, 8, 9].map((r) => (
              <option key={r} value={r}>
                {r}+
              </option>
            ))}
          </select>
        </div>

        <div className="controlItem">
          <label>Nominator</label>

          <select
            value={selectedNominator}
            onChange={(e) =>
              setSelectedNominator(e.target.value)
            }
          >
            <option value="All">All</option>

            {nominators.map((n) => (
              <option key={n} value={n}>
                {displayName(n)}
              </option>
            ))}
          </select>
        </div>

        <div className="controlItem">
          <label>Sort</label>

          <select
            value={sortOrder}
            onChange={(e) =>
              setSortOrder(e.target.value)
            }
          >
            <option value="newest">
              Newest First
            </option>

            <option value="rating">
              Highest Rated
            </option>
          </select>
        </div>
      </div>

      {filteredAndSorted.length === 0 ? (
        <p
          className="smallNote"
          style={{ marginTop: 12 }}
        >
          No albums match this filter.
        </p>
      ) : (
        <div style={{ marginTop: 12 }}>
          {filteredAndSorted.map((album) => {
            const avg = ratingsByAlbum[album.id];

            const dateKey = toDateKeyFromTimestamp(
              album.nominationDate
            );

            const isTodayAlbum =
              dateKey && dateKey === todayKey;

            const hasRated = user?.uid
              ? myRatedAlbumIds.has(album.id)
              : false;

            const trackResult =
              tracksByAlbum[album.id];

            const currentTrackStatus =
              trackStatus[album.id];

            return (
              <div
                className="albumCard"
                key={album.id}
              >
                <div className="albumRow">
                  <div className="albumThumb">
                    {album.coverUrl ? (
                      <img
                        src={album.coverUrl}
                        alt={`${album.title} cover`}
                      />
                    ) : (
                      <span
                        style={{
                          fontSize: 12,
                          color: "var(--club-muted)",
                        }}
                      >
                        No image
                      </span>
                    )}
                  </div>

                  <div>
                    <p className="albumTitle">
                      {album.title}{" "}

                      <span
                        style={{
                          fontWeight: 500,
                          color: "var(--club-muted)",
                        }}
                      >
                        — {album.artist}
                      </span>
                    </p>

                    <p className="albumSub">
                      Nominated by{" "}

                      <strong>
                        {displayName(album.nominatedBy)}
                      </strong>

                      {dateKey ? (
                        <>
                          {" "}
                          ·{" "}
                          <span className="muted">
                            Nominated:
                          </span>{" "}

                          <strong>{dateKey}</strong>
                        </>
                      ) : null}

                      {avg ? (
                        <>
                          {" "}
                          ·{" "}
                          <span className="muted">
                            Avg:
                          </span>{" "}

                          <strong>{avg}/10</strong>
                        </>
                      ) : (
                        <>
                          {" "}
                          ·{" "}
                          <span className="muted">
                            No ratings yet
                          </span>
                        </>
                      )}

                      {user && !hasRated ? (
                        <span
                          className="badgeFriday"
                          style={{ marginLeft: 10 }}
                        >
                          Not rated by you
                        </span>
                      ) : null}

                      {isTodayAlbum ? (
                        <span
                          className="badgeFriday"
                          style={{ marginLeft: 10 }}
                        >
                          Today’s album
                        </span>
                      ) : null}
                    </p>
                  </div>

                  <button
                    className="expandBtn"
                    onClick={() => toggleExpand(album)}
                  >
                    {expanded[album.id]
                      ? "Collapse"
                      : "Expand"}
                  </button>
                </div>

                {expanded[album.id] ? (
                  <div className="albumExpanded">
                    <div className="albumExpandedGrid">
                      <div className="albumHero">
                        {album.coverUrl ? (
                          <img
                            src={album.coverUrl}
                            alt={`${album.title} cover large`}
                          />
                        ) : null}
                      </div>

                      <div>
                        <div className="ratingRow">
                          <div>
                            <strong>Your rating</strong>
                          </div>

                          <select
                            value={
                              ratingsDraft[album.id] || ""
                            }
                            onChange={(e) =>
                              handleRate(
                                album.id,
                                e.target.value
                              )
                            }
                            style={{ maxWidth: 180 }}
                          >
                            <option value="">--</option>

                            {[...Array(10)].map((_, i) => (
                              <option
                                key={i + 1}
                                value={i + 1}
                              >
                                {i + 1}
                              </option>
                            ))}
                          </select>
                        </div>

                        {feedback[album.id] ? (
                          <div className="feedbackOk">
                            {feedback[album.id]}
                          </div>
                        ) : null}

                        <div style={{ marginTop: 10 }}>
                          <strong>Track listing</strong>

                          {currentTrackStatus ===
                          "loading" ? (
                            <p
                              className="smallNote"
                              style={{ marginTop: 6 }}
                            >
                              Loading tracks…
                            </p>
                          ) : trackResult?.tracks?.length ? (
                            <>
                              <ol className="trackList">
                                {trackResult.tracks.map(
                                  (track, idx) => (
                                    <li key={idx}>
                                      {track}
                                    </li>
                                  )
                                )}
                              </ol>

                              <p
                                className="smallNote"
                                style={{
                                  marginTop: 6,
                                  fontSize: 11,
                                  opacity: 0.7,
                                }}
                              >
                                Track listing via{" "}
                                {trackResult.source}
                              </p>
                            </>
                          ) : (
                            <>
                              <p
                                className="smallNote"
                                style={{ marginTop: 6 }}
                              >
                                {currentTrackStatus ===
                                "error"
                                  ? "Unable to retrieve tracks at the moment."
                                  : "No matching track listing found."}
                              </p>

                              <button
                                type="button"
                                className="expandBtn"
                                onClick={() =>
                                  loadAlbumTracks(album)
                                }
                              >
                                Retry track listing
                              </button>
                            </>
                          )}
                        </div>

                        <div style={{ marginTop: 12 }}>
                          <strong>Ratings</strong>

                          <div style={{ marginTop: 8 }}>
                            {allRatings
                              .filter(
                                (r) =>
                                  r.albumId === album.id
                              )
                              .map((r) => (
                                <div
                                  className="ratingItem"
                                  key={r.id}
                                >
                                  <strong>
                                    {displayName(
                                      r.username ||
                                        r.userEmail ||
                                        r.user
                                    )}
                                  </strong>{" "}

                                  rated{" "}

                                  <strong>
                                    {r.score}/10
                                  </strong>

                                  {r.comment ? (
                                    <>
                                      {" "}
                                      <em>
                                        “{r.comment}”
                                      </em>
                                    </>
                                  ) : null}
                                </div>
                              ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
