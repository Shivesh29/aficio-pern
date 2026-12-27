import { AppError } from '../../middleware/errorHandler';
import {
  cleanAlbumTitle,
  cleanTrackTitle,
  generateArtistVariants,
  isAlbumMatch,
  isArtistMatch,
  isLiveOrAcousticTitle,
  isTrackFuzzyMatch,
  normalizeTitle,
} from './catalog.normalization';
import {
  AlbumJoinedRow,
  ArtistRow,
  catalogRepository,
  TrackRow,
  YoutubeCatalogRow,
} from './catalog.repository';
import {
  coverArtClient,
  MusicBrainzArtist,
  musicBrainzClient,
  MusicBrainzRelease,
  MusicBrainzReleaseDetails,
} from './musicbrainz.client';

export function toArtistDto(artist: {
  id: number | null;
  name: string | null;
  music_brainz_id: string | null;
}) {
  return {
    id: artist.id,
    name: artist.name,
    musicBrainzId: artist.music_brainz_id,
  };
}

export function toAlbumDto(album: AlbumJoinedRow) {
  return {
    id: album.id,
    title: album.title,
    musicBrainzId: album.music_brainz_id,
    coverArtUrl: album.cover_art_url,
    artist:
      album.artist_id != null
        ? {
            id: album.artist_id,
            name: album.artist_name,
            musicBrainzId: album.artist_mbid,
          }
        : null,
  };
}

export function toTrackDto(track: TrackRow) {
  return {
    id: track.id,
    musicBrainzId: track.music_brainz_id,
    title: track.title,
    position: track.position,
    lengthMilliseconds: track.length_milliseconds,
  };
}

async function gatherArtistVariants(artistName: string, artistMbid?: string | null): Promise<string[]> {
  const variants = new Set<string>(generateArtistVariants(artistName));
  if (artistMbid && !artistMbid.startsWith('yt-')) {
    try {
      const mbidArtists = await catalogRepository.findAllArtistsByMbid(artistMbid);
      for (const a of mbidArtists) {
        for (const v of generateArtistVariants(a.name)) {
          variants.add(v);
        }
      }
    } catch {
      // non-fatal
    }
  }
  return Array.from(variants);
}

export async function fetchAlbumCatalogRows(
  artistName: string,
  artistVariants: string[],
  albumTitle: string
): Promise<YoutubeCatalogRow[]> {
  if (!albumTitle.trim()) return [];
  const cleanAlbum = cleanAlbumTitle(albumTitle);
  const isLive = isLiveOrAcousticTitle(albumTitle);
  const allVariants = Array.from(new Set([artistName.trim(), ...artistVariants].filter(Boolean)));

  for (const variant of allVariants) {
    try {
      const exactRows = await catalogRepository.queryYoutubeCatalogExactAlbum(
        variant,
        albumTitle,
        cleanAlbum
      );
      if (exactRows.length) return exactRows;
    } catch {
      // continue to next variant
    }
  }

  for (const variant of allVariants) {
    try {
      const prefixRows = await catalogRepository.queryYoutubeCatalogPrefixAlbum(
        variant,
        albumTitle,
        cleanAlbum
      );
      if (prefixRows.length) return prefixRows;
    } catch {
      // continue
    }
  }

  for (const variant of allVariants) {
    try {
      const candAlbums = await catalogRepository.queryYoutubeCatalogDistinctAlbumsByArtist(variant);
      const matched = candAlbums.filter((cand) => {
        if (isLive && !isLiveOrAcousticTitle(cand)) return false;
        if (!isLive && isLiveOrAcousticTitle(cand)) return false;
        return isAlbumMatch(albumTitle, cand) || isAlbumMatch(cleanAlbum, cand);
      });
      if (matched.length) {
        const rows = await catalogRepository.queryYoutubeCatalogByArtistAndAlbums(variant, matched);
        if (rows.length) return rows;
      }
    } catch {
      // continue
    }
  }

  return [];
}

function findBestCatalogMatch(
  targetCleanTitle: string,
  targetLengthMs: number | null,
  catalogRows: YoutubeCatalogRow[]
): YoutubeCatalogRow | null {
  if (!targetCleanTitle.trim() || !catalogRows.length) return null;
  const tLower = targetCleanTitle.trim().toLowerCase();

  for (const row of catalogRows) {
    if (cleanTrackTitle(row.title).toLowerCase() === tLower) return row;
  }
  for (const row of catalogRows) {
    const c = cleanTrackTitle(row.title).toLowerCase();
    if (c.startsWith(tLower) || tLower.startsWith(c)) return row;
  }
  for (const row of catalogRows) {
    const c = cleanTrackTitle(row.title).toLowerCase();
    if (c.includes(tLower) || tLower.includes(c)) return row;
  }
  for (const row of catalogRows) {
    if (isTrackFuzzyMatch(targetCleanTitle, targetLengthMs, row.title, row.duration)) return row;
  }
  return null;
}

async function getOrCreateArtist(name: string, mbid: string | null): Promise<ArtistRow> {
  if (mbid) {
    const existing = await catalogRepository.findArtistByMbid(mbid);
    if (existing) return existing;
  } else {
    const existing = await catalogRepository.findArtistByName(name);
    if (existing) return existing;
  }
  return catalogRepository.createArtist(name, mbid);
}

async function syncTracksFromReleaseDetails(
  details: MusicBrainzReleaseDetails,
  album: AlbumJoinedRow
): Promise<void> {
  if (!details.media?.length) return;
  const existingTracks = await catalogRepository.findTracksByAlbumId(album.id);
  const expectedCount = details.media.reduce((sum, m) => sum + (m.tracks?.length ?? 0), 0);

  if (existingTracks.length > 0 && existingTracks.length === expectedCount) return;
  if (existingTracks.length > 0) {
    await catalogRepository.deleteTracksByAlbumId(album.id);
  }

  let position = 1;
  const toInsert: Array<{
    musicBrainzId: string;
    title: string;
    position: number;
    lengthMilliseconds: number | null;
    albumId: number;
  }> = [];

  for (const media of details.media) {
    for (const mbTrack of media.tracks ?? []) {
      const rec = mbTrack.recording;
      const trackMbid =
        rec?.id || mbTrack.id?.trim() || `${album.music_brainz_id}-trk-${position}`;
      const title = rec?.title?.trim() || mbTrack.title?.trim() || `Track ${position}`;
      const lengthMs = rec?.length ?? mbTrack.length ?? null;
      toInsert.push({
        musicBrainzId: trackMbid,
        title,
        position: position++,
        lengthMilliseconds: lengthMs,
        albumId: album.id,
      });
    }
  }

  await catalogRepository.insertTracks(toInsert);
}

async function syncAlbumFromYoutubeCatalog(syntheticId: string): Promise<AlbumJoinedRow> {
  const existing = await catalogRepository.findAlbumByMusicBrainzId(syntheticId);
  if (existing) return existing;

  let decoded: string;
  try {
    decoded = Buffer.from(syntheticId.slice(3), 'base64url').toString('utf8');
  } catch {
    throw new AppError(400, `Invalid dataset release id: ${syntheticId}`);
  }

  const sepIdx = decoded.indexOf('::');
  if (sepIdx < 0) {
    throw new AppError(400, `Malformed dataset release id: ${syntheticId}`);
  }
  const artistName = decoded.slice(0, sepIdx);
  const albumTitle = decoded.slice(sepIdx + 2);

  const artist = await getOrCreateArtist(artistName, null);
  const album = await catalogRepository.createAlbum(albumTitle, syntheticId, artist.id);

  let rows: YoutubeCatalogRow[] = [];
  try {
    rows = await catalogRepository.queryYoutubeCatalogExactAlbum(
      artistName,
      albumTitle,
      cleanAlbumTitle(albumTitle)
    );
  } catch {
    rows = [];
  }

  if (rows.length) {
    await catalogRepository.insertTracks(
      rows.map((r, idx) => ({
        musicBrainzId: `yt-trk:${r.song_id}`,
        title: cleanTrackTitle(r.title),
        position: idx + 1,
        lengthMilliseconds: r.duration != null ? r.duration * 1000 : null,
        albumId: album.id,
        youtubeVideoId: r.song_id,
      }))
    );
    const cover = `https://img.youtube.com/vi/${rows[0].song_id}/hqdefault.jpg`;
    await catalogRepository.updateAlbumCoverArt(album.id, cover);
    album.cover_art_url = cover;
  }

  return album;
}

export const catalogService = {
  async getAlbums(params: {
    userOnly: boolean;
    syncedOnly: boolean;
    limit: number;
    username?: string | null;
  }) {
    const maxLimit = Math.min(Math.max(1, params.limit || 60), 120);
    if (params.userOnly) {
      if (!params.username?.trim()) return [];
      const rows = await catalogRepository.findUserHistoryAlbums(
        params.username.trim(),
        params.syncedOnly,
        maxLimit
      );
      return rows.map(toAlbumDto);
    }
    const rows = await catalogRepository.findAlbums(params.syncedOnly, maxLimit);
    return rows.map(toAlbumDto);
  },

  async getAlbumById(id: number, viewerUsername?: string | null) {
    const album = await catalogRepository.findAlbumById(id);
    if (!album) throw new AppError(404, 'Album not found');

    if (!album.cover_art_url && album.music_brainz_id && !album.music_brainz_id.startsWith('yt-')) {
      try {
        const details = await musicBrainzClient.getReleaseDetails(album.music_brainz_id);
        const rgId = details?.['release-group']?.id;
        const cover = await coverArtClient.findFrontCover(album.music_brainz_id, rgId);
        if (cover) {
          await catalogRepository.updateAlbumCoverArt(album.id, cover);
          album.cover_art_url = cover;
        }
      } catch {
        // non-fatal
      }
    }

    if (viewerUsername?.trim() && viewerUsername.trim().toLowerCase() !== 'default') {
      try {
        await catalogRepository.upsertUserAlbumHistory(viewerUsername.trim(), album.id, false);
      } catch {
        // non-fatal
      }
    }

    return toAlbumDto(album);
  },

  async getPersonalizedFeed(username: string | null | undefined, limit: number) {
    const targetLimit = limit <= 0 || limit > 20 ? 12 : limit;
    if (!username?.trim()) return [];

    const history = await catalogRepository.findUserHistoryAlbums(username.trim(), false, 120);
    if (!history.length) return [];

    const playedIds = new Set<number>();
    const playedTitles = new Set<string>();
    const userArtists = new Map<number, { id: number; name: string; mbid: string | null }>();
    const lastPlayedByArtist = new Map<number, string>();

    for (const alb of history) {
      playedIds.add(alb.id);
      if (alb.title) playedTitles.add(normalizeTitle(alb.title));
      if (alb.artist_id != null && !userArtists.has(alb.artist_id)) {
        userArtists.set(alb.artist_id, {
          id: alb.artist_id,
          name: alb.artist_name ?? 'Unknown Artist',
          mbid: alb.artist_mbid,
        });
        lastPlayedByArtist.set(alb.artist_id, alb.title);
      }
    }

    const feed: Array<{
      id: number | null;
      title: string;
      musicBrainzId: string | null;
      coverArtUrl: string | null;
      artistName: string;
      artistMusicBrainzId: string | null;
      date: string | null;
      trackCount: number | null;
      inCatalog: boolean;
      reason: string;
    }> = [];
    const includedMbids = new Set<string>();
    const includedTitles = new Set<string>(playedTitles);

    for (const artist of userArtists.values()) {
      const albums = await catalogRepository.findAlbumsByArtistId(artist.id);
      for (const alb of albums) {
        const trackCount = await catalogRepository.countTracksByAlbumId(alb.id);
        if (trackCount < 5) continue;
        const norm = normalizeTitle(alb.title);
        if (
          !playedIds.has(alb.id) &&
          !playedTitles.has(norm) &&
          includedTitles.add(norm) &&
          alb.music_brainz_id &&
          !includedMbids.has(alb.music_brainz_id)
        ) {
          includedMbids.add(alb.music_brainz_id);
          feed.push({
            id: alb.id,
            title: alb.title,
            musicBrainzId: alb.music_brainz_id,
            coverArtUrl: alb.cover_art_url,
            artistName: artist.name,
            artistMusicBrainzId: artist.mbid,
            date: null,
            trackCount,
            inCatalog: true,
            reason: `Because you listened to ${lastPlayedByArtist.get(artist.id)}`,
          });
          if (feed.length >= targetLimit) return feed;
        }
      }
    }

    for (const artist of userArtists.values()) {
      if (!artist.mbid || artist.mbid.startsWith('yt-')) continue;
      try {
        const mbReleases = await musicBrainzClient.getArtistReleases(artist.mbid);
        let added = 0;
        for (const rel of mbReleases.releases) {
          const trackCount = rel['track-count'] ?? 0;
          if (trackCount < 5 || !rel.title?.trim()) continue;
          const pType = rel['release-group']?.['primary-type'];
          if (pType && pType.toLowerCase() !== 'album') continue;
          const norm = normalizeTitle(rel.title);
          if (!playedTitles.has(norm) && !includedTitles.has(norm) && !includedMbids.has(rel.id)) {
            includedTitles.add(norm);
            includedMbids.add(rel.id);
            feed.push({
              id: null,
              title: rel.title,
              musicBrainzId: rel.id,
              coverArtUrl: null,
              artistName: artist.name,
              artistMusicBrainzId: artist.mbid,
              date: rel.date ?? rel['release-group']?.['first-release-date'] ?? null,
              trackCount,
              inCatalog: false,
              reason: `From your library artist: ${artist.name}`,
            });
            added++;
            if (feed.length >= targetLimit) return feed;
            if (added >= 2) break;
          }
        }
      } catch {
        // continue
      }
    }

    return feed;
  },

  async reconcileTracksWithDataset(album: AlbumJoinedRow): Promise<TrackRow[]> {
    const existing = await catalogRepository.findTracksByAlbumId(album.id);
    if (!album.artist_name?.trim() || !album.title?.trim()) return existing;

    let catalogRows: YoutubeCatalogRow[] = [];
    try {
      const variants = await gatherArtistVariants(album.artist_name, album.artist_mbid);
      catalogRows = await fetchAlbumCatalogRows(album.artist_name, variants, album.title);
    } catch {
      return existing;
    }

    if (!catalogRows.length) return existing;

    const isLiveAlbum = isLiveOrAcousticTitle(album.title);
    const hasMissingVideo = existing.some((t) => !t.youtube_video_id?.trim());
    const hasMissingTracks = catalogRows.length > existing.length;
    if (!hasMissingTracks && !hasMissingVideo && !isLiveAlbum) {
      return existing;
    }

    const matchedSongIds = new Set<string>();
    for (const track of existing) {
      const match = findBestCatalogMatch(
        cleanTrackTitle(track.title),
        track.length_milliseconds,
        catalogRows
      );
      if (match) {
        matchedSongIds.add(match.song_id);
        if (!track.youtube_video_id?.trim() || isLiveAlbum) {
          await catalogRepository.updateTrackYoutubeVideoId(track.id, match.song_id);
        }
      }
    }

    let nextPos = existing.length + 1;
    const toAdd: Array<{
      musicBrainzId: string;
      title: string;
      position: number;
      lengthMilliseconds: number | null;
      albumId: number;
      youtubeVideoId: string;
    }> = [];

    for (const row of catalogRows) {
      if (matchedSongIds.has(row.song_id)) continue;
      const cleanTitle = cleanTrackTitle(row.title);
      const duplicate = existing.some(
        (et) =>
          cleanTrackTitle(et.title).toLowerCase() === cleanTitle.toLowerCase() ||
          isTrackFuzzyMatch(et.title, et.length_milliseconds, cleanTitle, row.duration)
      );
      if (!duplicate) {
        matchedSongIds.add(row.song_id);
        toAdd.push({
          musicBrainzId: `yt-trk:${row.song_id}`,
          title: cleanTitle,
          position: nextPos++,
          lengthMilliseconds: row.duration != null ? row.duration * 1000 : null,
          albumId: album.id,
          youtubeVideoId: row.song_id,
        });
      }
    }

    if (toAdd.length) {
      await catalogRepository.insertTracks(toAdd);
    }
    return catalogRepository.findTracksByAlbumId(album.id);
  },

  async syncAlbum(musicBrainzId: string, viewerUsername?: string | null) {
    let album: AlbumJoinedRow | null = null;
    if (musicBrainzId.startsWith('yt-')) {
      album = await syncAlbumFromYoutubeCatalog(musicBrainzId);
    } else {
      album = await catalogRepository.findAlbumByMusicBrainzId(musicBrainzId);
      if (album && (await catalogRepository.countTracksByAlbumId(album.id)) > 0) {
        await this.reconcileTracksWithDataset(album);
      } else {
        const details = await musicBrainzClient.getReleaseDetails(musicBrainzId);
        if (!details) {
          throw new AppError(404, `Release not found on MusicBrainz for id: ${musicBrainzId}`);
        }
        const canonicalId = details.id || musicBrainzId;
        if (!album && canonicalId.toLowerCase() !== musicBrainzId.toLowerCase()) {
          album = await catalogRepository.findAlbumByMusicBrainzId(canonicalId);
        }

        const expectedTracks = (details.media ?? []).reduce(
          (sum, m) => sum + (m.tracks?.length ?? 0),
          0
        );
        if (expectedTracks <= 0) {
          throw new AppError(
            400,
            'Cannot sync empty release: this release has 0 tracks listed on MusicBrainz.'
          );
        }

        if (!album) {
          const credit = details['artist-credit']?.[0];
          const artistName =
            credit?.name?.trim() || credit?.artist?.name?.trim() || 'Unknown Artist';
          const artistMbid = credit?.artist?.id ?? null;
          const artist = await getOrCreateArtist(artistName, artistMbid);
          album = await catalogRepository.createAlbum(
            details.title || 'Untitled Album',
            canonicalId,
            artist.id
          );
        } else if (album.music_brainz_id !== canonicalId) {
          await catalogRepository.updateAlbumMusicBrainzId(album.id, canonicalId);
          album.music_brainz_id = canonicalId;
        }

        if (!album.cover_art_url) {
          const cover = await coverArtClient.findFrontCover(
            canonicalId,
            details['release-group']?.id
          );
          if (cover) {
            await catalogRepository.updateAlbumCoverArt(album.id, cover);
            album.cover_art_url = cover;
          }
        }

        await syncTracksFromReleaseDetails(details, album);
        await this.reconcileTracksWithDataset(album);
      }
    }

    if (viewerUsername?.trim()) {
      try {
        await catalogRepository.upsertUserAlbumHistory(viewerUsername.trim(), album.id, true);
      } catch {
        // non-fatal
      }
    }

    return toAlbumDto(album);
  },

  async searchReleasesWithDataset(query: string) {
    if (!query.trim()) return { count: 0, releases: [] };

    let mbReleases: MusicBrainzRelease[] = [];
    try {
      const mb = await musicBrainzClient.searchReleases(query);
      mbReleases = mb.releases;
    } catch {
      mbReleases = [];
    }

    let catalogRows: Array<{ artist: string; album: string; track_count: number }> = [];
    try {
      catalogRows = await catalogRepository.searchYoutubeCatalogAlbums(query);
    } catch {
      catalogRows = [];
    }

    let localAlbums: AlbumJoinedRow[] = [];
    try {
      localAlbums = await catalogRepository.searchLocalAlbumsByTitle(query.trim());
    } catch {
      localAlbums = [];
    }

    const combined: MusicBrainzRelease[] = [];
    const seenKeys = new Set<string>();
    const coveredCatalog = new Set<string>();

    for (const rel of mbReleases) {
      if (!rel.title?.trim()) continue;
      const aName = rel['artist-credit']?.[0]?.name ?? '';
      let matched = localAlbums.some((la) => isAlbumMatch(rel.title, la.title));
      if (!matched) {
        for (const crow of catalogRows) {
          if (
            isAlbumMatch(rel.title, crow.album) &&
            (!aName ||
              aName.toLowerCase() === crow.artist.toLowerCase() ||
              isAlbumMatch(aName, crow.artist))
          ) {
            matched = true;
            coveredCatalog.add(`${normalizeTitle(crow.artist)}::${normalizeTitle(crow.album)}`);
            break;
          }
        }
      }
      if (matched) {
        const key = `${normalizeTitle(aName)}::${normalizeTitle(rel.title)}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          combined.push(rel);
        }
      }
    }

    for (const row of catalogRows) {
      if (!row.artist || !row.album?.trim()) continue;
      const key = `${normalizeTitle(row.artist)}::${normalizeTitle(row.album)}`;
      if (coveredCatalog.has(key) || seenKeys.has(key)) continue;
      seenKeys.add(key);

      const syntheticId = `yt-${Buffer.from(`${row.artist}::${row.album}`, 'utf8').toString('base64url')}`;
      const pType = row.track_count >= 5 ? 'Album' : row.track_count >= 2 ? 'EP' : 'Single';
      const rel: MusicBrainzRelease = {
        id: syntheticId,
        title: row.album,
        country: 'XW',
        status: 'Official',
        score: 95,
        'track-count': row.track_count,
        'artist-credit': [{ name: row.artist, artist: { name: row.artist } }],
        'release-group': { title: row.album, 'primary-type': pType },
      };

      const qLower = query.trim().toLowerCase();
      if (row.album.toLowerCase() === qLower || row.artist.toLowerCase() === qLower) {
        combined.unshift(rel);
      } else {
        combined.push(rel);
      }
    }

    return { count: combined.length, releases: combined };
  },

  async searchArtistsWithDataset(query: string) {
    if (!query.trim()) return { count: 0, artists: [] };

    let mbArtists: MusicBrainzArtist[] = [];
    try {
      const mb = await musicBrainzClient.searchArtists(query);
      mbArtists = mb.artists;
    } catch {
      mbArtists = [];
    }

    const filtered: MusicBrainzArtist[] = [];
    const seen = new Set<string>();

    for (const a of mbArtists) {
      if (!a.name?.trim()) continue;
      const variants = generateArtistVariants(a.name);
      const inCat = await catalogRepository.hasArtistInYoutubeCatalog(variants).catch(() => false);
      const inLocal =
        inCat ||
        Boolean(
          await catalogRepository
            .findArtistByName(a.name.trim())
            .then(async (ar) => ar && (await catalogRepository.findAlbumsByArtistId(ar.id)).length > 0)
            .catch(() => false)
        );
      if (inLocal && !seen.has(a.name.toLowerCase().trim())) {
        seen.add(a.name.toLowerCase().trim());
        filtered.push(a);
      }
    }

    try {
      const catArtists = await catalogRepository.searchYoutubeCatalogArtists(query);
      for (const name of catArtists) {
        if (!name.trim()) continue;
        const key = name.toLowerCase().trim();
        if (!seen.has(key)) {
          seen.add(key);
          filtered.push({
            id: `yt-art-${Buffer.from(name, 'utf8').toString('base64url')}`,
            name,
            country: null,
            disambiguation: 'Dataset Catalog Artist',
            type: 'Person/Group',
          });
        }
      }
    } catch {
      // non-fatal
    }

    return { count: filtered.length, artists: filtered };
  },

  async getArtistReleasesWithDataset(artistId: string) {
    let mbReleases: MusicBrainzRelease[] = [];
    let artistName: string | null = null;

    if (artistId.startsWith('yt-art-')) {
      try {
        artistName = Buffer.from(artistId.slice(7), 'base64url').toString('utf8');
      } catch {
        artistName = null;
      }
    } else {
      try {
        mbReleases = (await musicBrainzClient.getArtistReleases(artistId)).releases;
      } catch {
        mbReleases = [];
      }
      try {
        const details = await musicBrainzClient.getArtistDetails(artistId);
        artistName = details?.name ?? null;
      } catch {
        // ignore
      }
      if (!artistName) {
        const local = await catalogRepository.findArtistByMbid(artistId);
        artistName = local?.name ?? null;
      }
    }

    if (!artistName?.trim()) {
      return { count: mbReleases.length, releases: mbReleases };
    }

    const variants = new Set(await gatherArtistVariants(artistName, artistId));
    try {
      const prefix = artistName.length >= 4 ? `${artistName.slice(0, 4)}%` : `${artistName}%`;
      const found = await catalogRepository.queryYoutubeCatalogDistinctArtistsLike(artistName, prefix);
      for (const candidate of found) {
        if (isArtistMatch(artistName, candidate)) variants.add(candidate);
      }
    } catch {
      // ignore
    }

    const catalogMap = new Map<string, number>();
    const seenCatLower = new Set<string>();
    for (const v of variants) {
      const rows = await catalogRepository.queryYoutubeCatalogArtistAlbumCounts(v);
      for (const r of rows) {
        const key = r.album.toLowerCase().trim();
        if (!seenCatLower.has(key)) {
          seenCatLower.add(key);
          catalogMap.set(r.album, r.track_count);
        }
      }
    }

    const combined: MusicBrainzRelease[] = [];
    const seenNormTitles = new Set<string>();
    const matchedCatalogNames = new Set<string>();
    const localAlbums: AlbumJoinedRow[] = [];

    if (!artistId.startsWith('yt-')) {
      const localArtist = await catalogRepository.findArtistByMbid(artistId);
      if (localArtist) {
        const albs = await catalogRepository.findAlbumsByArtistId(localArtist.id);
        for (const alb of albs) {
          localAlbums.push(alb);
          if (alb.music_brainz_id && !alb.music_brainz_id.startsWith('yt-')) {
            const norm = normalizeTitle(alb.title);
            if (!seenNormTitles.has(norm)) {
              seenNormTitles.add(norm);
              const trackCount = await catalogRepository.countTracksByAlbumId(alb.id);
              combined.push({
                id: alb.music_brainz_id,
                title: alb.title,
                country: 'XW',
                status: 'Official',
                score: 100,
                'track-count': trackCount,
                'artist-credit': [{ name: artistName, artist: { id: artistId, name: artistName } }],
                'release-group': { id: alb.music_brainz_id, title: alb.title, 'primary-type': 'Album' },
              });
              matchedCatalogNames.add(alb.title);
            }
          }
        }
      }
    }

    for (const rel of mbReleases) {
      if (!rel.title?.trim()) continue;
      const matchesLocal = localAlbums.some((la) => isAlbumMatch(rel.title, la.title));
      const matchedCat = matchesLocal
        ? ''
        : Array.from(catalogMap.keys()).find((cat) => isAlbumMatch(rel.title, cat)) ?? null;
      if (matchedCat !== null) {
        const norm = normalizeTitle(rel.title);
        if (!seenNormTitles.has(norm)) {
          seenNormTitles.add(norm);
          combined.push(rel);
          if (matchedCat) matchedCatalogNames.add(matchedCat);
        }
      }
    }

    for (const [catAlbum, trackCount] of catalogMap.entries()) {
      if (matchedCatalogNames.has(catAlbum)) continue;
      const norm = normalizeTitle(catAlbum);
      if (seenNormTitles.has(norm)) continue;
      seenNormTitles.add(norm);

      const syntheticId = `yt-${Buffer.from(`${artistName}::${catAlbum}`, 'utf8').toString('base64url')}`;
      const pType = trackCount >= 5 ? 'Album' : trackCount >= 2 ? 'EP' : 'Single';
      combined.push({
        id: syntheticId,
        title: catAlbum,
        country: 'XW',
        status: 'Official',
        score: 95,
        'track-count': trackCount,
        'artist-credit': [{ name: artistName, artist: { id: artistId, name: artistName } }],
        'release-group': { title: catAlbum, 'primary-type': pType },
      });
    }

    return { count: combined.length, releases: combined };
  },
};
