import { redis } from '../../config/redis';
import { AppError } from '../../middleware/errorHandler';
import {
  cleanTrackTitle,
  generateArtistVariants,
  isLiveOrAcousticTitle,
  isTrackFuzzyMatch,
} from './catalog.normalization';
import { AlbumJoinedRow, catalogRepository, TrackRow, YoutubeCatalogRow } from './catalog.repository';
import { catalogService, fetchAlbumCatalogRows, toTrackDto } from './catalog.service';
import { musicBrainzClient } from './musicbrainz.client';

function buildPlaybackResponse(params: {
  track: TrackRow;
  album: AlbumJoinedRow | null;
  youtubeVideoId: string | null;
  source: string;
}) {
  return {
    trackId: params.track.id,
    title: params.track.title,
    position: params.track.position,
    lengthMilliseconds: params.track.length_milliseconds,
    artistName: params.album?.artist_name ?? 'Unknown Artist',
    albumTitle: params.album?.title ?? 'Unknown Album',
    albumId: params.album?.id ?? null,
    coverArtUrl: params.album?.cover_art_url ?? null,
    youtubeVideoId: params.youtubeVideoId,
    searchQuery: null,
    source: params.source,
    newlyDiscovered: false,
    dailyDiscoveriesUsed: 0,
    dailyDiscoveriesLimit: 0,
    remainingDiscoveries: 0,
    quotaUnitsUsedThisRequest: 0,
    quotaActionDetails: null,
    totalSystemSearchesToday: null,
    totalSystemUnitsToday: null,
  };
}

function normalizeTitleForCatalog(title: string): string {
  return cleanTrackTitle(title).toLowerCase();
}

async function populateSiblingsFromCatalog(
  album: AlbumJoinedRow,
  artistName: string,
  preloadedRows: YoutubeCatalogRow[]
): Promise<void> {
  const albumTracks = await catalogRepository.findTracksByAlbumId(album.id);
  const isLive = isLiveOrAcousticTitle(album.title);
  const missing = albumTracks.filter((t) => !t.youtube_video_id?.trim() || isLive);
  if (!missing.length) return;

  const variants = generateArtistVariants(artistName);
  const rows = preloadedRows.length
    ? preloadedRows
    : await fetchAlbumCatalogRows(artistName, variants, album.title);
  if (!rows.length) return;

  for (const track of missing) {
    const clean = cleanTrackTitle(track.title);
    const match = rows.find((r) =>
      isTrackFuzzyMatch(clean, track.length_milliseconds, r.title, r.duration)
    );
    if (match?.song_id) {
      await catalogRepository.updateTrackYoutubeVideoId(track.id, match.song_id.trim());
    }
  }
}

async function resolveFromYoutubeCatalog(
  track: TrackRow,
  album: AlbumJoinedRow | null,
  artistName: string
): Promise<string | null> {
  const title = track.title?.trim();
  if (!title || !artistName.trim() || artistName === 'Unknown Artist') return null;

  const albumTitle = album?.title?.trim() ?? '';
  const variants = new Set<string>(generateArtistVariants(artistName));
  if (album?.artist_mbid) {
    const mbArtists = await catalogRepository.findAllArtistsByMbid(album.artist_mbid).catch(() => []);
    for (const a of mbArtists) {
      for (const v of generateArtistVariants(a.name)) variants.add(v);
    }
  }

  if (albumTitle) {
    const albumRows = await fetchAlbumCatalogRows(artistName, Array.from(variants), albumTitle);
    const matched = albumRows.find((r) =>
      isTrackFuzzyMatch(title, track.length_milliseconds, r.title, r.duration)
    );
    if (matched?.song_id?.trim()) {
      const videoId = matched.song_id.trim();
      await catalogRepository.updateTrackYoutubeVideoId(track.id, videoId);
      if (album) {
        await populateSiblingsFromCatalog(album, artistName, albumRows).catch(() => {});
      }
      return videoId;
    }
  }

  if (isLiveOrAcousticTitle(albumTitle)) {
    return null;
  }

  const normalized = normalizeTitleForCatalog(title);
  for (const variant of variants) {
    const byExact = await catalogRepository.findSongByArtistAndTitle(variant, title, albumTitle);
    const videoId =
      byExact ||
      (normalized && normalized !== title.toLowerCase()
        ? await catalogRepository.findSongByArtistAndTitle(variant, normalized, albumTitle)
        : null);
    if (videoId) {
      await catalogRepository.updateTrackYoutubeVideoId(track.id, videoId);
      if (album) {
        await populateSiblingsFromCatalog(album, variant, []).catch(() => {});
      }
      return videoId;
    }
  }

  return null;
}

export const playbackService = {
  async getTracksForAlbum(albumId: number) {
    const album = await catalogRepository.findAlbumById(albumId);
    if (album) {
      const tracks = await catalogService.reconcileTracksWithDataset(album);
      return tracks.map(toTrackDto);
    }
    const tracks = await catalogRepository.findTracksByAlbumId(albumId);
    return tracks.map(toTrackDto);
  },

  async getPlayback(trackId: number, username?: string | null) {
    const found = await catalogRepository.findTrackWithAlbum(trackId);
    if (!found) {
      throw new AppError(404, `Track not found with id: ${trackId}`);
    }

    const { track, album } = found;
    const artistName = album?.artist_name ?? 'Unknown Artist';

    if (track.youtube_video_id?.trim()) {
      if (album && username?.trim()) {
        await catalogRepository
          .upsertUserAlbumHistory(username.trim(), album.id, false)
          .catch(() => {});
      }
      return buildPlaybackResponse({
        track,
        album,
        youtubeVideoId: track.youtube_video_id.trim(),
        source: 'cached',
      });
    }

    let videoId: string | null = null;
    let source = 'unavailable';

    try {
      videoId = await resolveFromYoutubeCatalog(track, album, artistName);
      if (videoId) source = 'youtube_catalog';
    } catch {
      videoId = null;
    }

    if (videoId && album && username?.trim()) {
      await catalogRepository
        .upsertUserAlbumHistory(username.trim(), album.id, false)
        .catch(() => {});
    }

    return buildPlaybackResponse({ track, album, youtubeVideoId: videoId, source });
  },

  async reportRestricted(trackId: number, username?: string | null) {
    const found = await catalogRepository.findTrackWithAlbum(trackId);
    if (!found) return null;

    const { track, album } = found;
    const badVideoId = track.youtube_video_id?.trim();

    if (badVideoId) {
      await catalogRepository.updateTrackYoutubeVideoId(track.id, null);
      await catalogRepository.purgeYoutubeCatalogSong(badVideoId).catch(() => {});
      if (redis) {
        await redis.sadd('blacklist:youtube_restricted', badVideoId).catch(() => {});
      }
      if (album) {
        await catalogRepository.clearBadVideoIdOnAlbumTracks(album.id, badVideoId).catch(() => {});
      }
    }

    if (album?.youtube_playlist_id?.trim()) {
      if (redis) {
        await redis.sadd('blacklist:playlist_restricted', album.youtube_playlist_id).catch(() => {});
      }
      await catalogRepository.clearAlbumPlaylistId(album.id).catch(() => {});
    }

    return this.getPlayback(trackId, username);
  },

  async importTracks(albumId: number, releaseId: string) {
    const album = await catalogRepository.findAlbumById(albumId);
    if (!album) throw new AppError(404, 'Album not found');

    const details = await musicBrainzClient.getReleaseDetails(releaseId);
    if (!details) throw new AppError(404, 'Release not found on MusicBrainz');

    const existing = await catalogRepository.findTracksByAlbumId(albumId);
    const expectedTotal = (details.media ?? []).reduce(
      (sum, m) => sum + (m.tracks?.length ?? 0),
      0
    );
    if (existing.length > 0 && existing.length === expectedTotal) {
      return existing.map(toTrackDto);
    }

    if (existing.length > 0) {
      await catalogRepository.deleteTracksByAlbumId(albumId);
    }

    let pos = 1;
    const toInsert: Array<{
      musicBrainzId: string;
      title: string;
      position: number;
      lengthMilliseconds: number | null;
      albumId: number;
    }> = [];

    for (const media of details.media ?? []) {
      for (const mbTrack of media.tracks ?? []) {
        const rec = mbTrack.recording;
        toInsert.push({
          musicBrainzId:
            mbTrack.id?.trim() || rec?.id || `${album.music_brainz_id}-trk-${pos}`,
          title: rec?.title?.trim() || mbTrack.title?.trim() || `Track ${pos}`,
          position: pos++,
          lengthMilliseconds: rec?.length ?? mbTrack.length ?? null,
          albumId,
        });
      }
    }

    const created = await catalogRepository.insertTracks(toInsert);
    return created.map(toTrackDto);
  },

  getQuota(clientId: string) {
    return {
      clientId,
      isOwner: false,
      hasCustomKey: false,
      dailyLimit: 0,
      usedToday: 0,
      remaining: 0,
      isExhausted: false,
      unlimited: false,
    };
  },
};
