import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { catalogRepository } from './catalog.repository';
import { catalogService, toAlbumDto, toArtistDto } from './catalog.service';
import { coverArtClient, musicBrainzClient, MusicBrainzRelease } from './musicbrainz.client';
import { playbackService } from './playback.service';

function resolveUsername(req: Request): string | null {
  if (typeof req.query.username === 'string' && req.query.username.trim()) {
    return req.query.username.trim();
  }
  if (req.auth?.username) return req.auth.username;

  const headerUser = req.headers['x-user-username'] || req.headers['x-user-identity'];
  if (typeof headerUser === 'string' && headerUser.trim()) return headerUser.trim();

  const headerEmail = req.headers['x-user-email'];
  if (typeof headerEmail === 'string' && headerEmail.trim()) {
    return headerEmail.split('@')[0].trim();
  }
  return null;
}

function resolveClientId(req: Request): string {
  const username = resolveUsername(req);
  if (username) return `user:${username}`;
  return `ip:${req.ip || 'anonymous'}`;
}

const createAlbumSchema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  musicBrainzId: z.string().optional().nullable(),
});

const createArtistSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  musicBrainzId: z.string().optional().nullable(),
});

export const catalogRouter = Router();

// ──────────────── Albums ────────────────

catalogRouter.get(
  '/albums',
  asyncHandler(async (req: Request, res: Response) => {
    const userOnly = req.query.userOnly === 'true';
    const syncedOnly = req.query.syncedOnly === 'true';
    const limit = Number(req.query.limit ?? 60);
    const albums = await catalogService.getAlbums({
      userOnly,
      syncedOnly,
      limit,
      username: resolveUsername(req),
    });
    res.json(albums);
  })
);

catalogRouter.get(
  '/albums/my',
  asyncHandler(async (req: Request, res: Response) => {
    const syncedOnly = req.query.syncedOnly === 'true';
    const limit = Number(req.query.limit ?? 60);
    const albums = await catalogService.getAlbums({
      userOnly: true,
      syncedOnly,
      limit,
      username: resolveUsername(req),
    });
    res.json(albums);
  })
);

catalogRouter.get(
  '/albums/feed',
  asyncHandler(async (req: Request, res: Response) => {
    const limit = Number(req.query.limit ?? 12);
    const feed = await catalogService.getPersonalizedFeed(resolveUsername(req), limit);
    res.json(feed);
  })
);

catalogRouter.get(
  '/albums/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(404, 'Album not found');
    const album = await catalogService.getAlbumById(id, resolveUsername(req));
    res.json(album);
  })
);

catalogRouter.post(
  '/albums',
  asyncHandler(async (req: Request, res: Response) => {
    const artistId = Number(req.query.artistId);
    if (!Number.isInteger(artistId) || artistId <= 0) {
      throw new AppError(400, 'Valid artistId is required');
    }
    const body = createAlbumSchema.parse(req.body);
    const artist = await catalogRepository.findArtistById(artistId);
    if (!artist) throw new AppError(404, 'Artist not found');
    const created = await catalogRepository.createAlbum(
      body.title,
      body.musicBrainzId ?? null,
      artist.id
    );
    res.json(toAlbumDto(created));
  })
);

catalogRouter.post(
  '/albums/import',
  asyncHandler(async (req: Request, res: Response) => {
    const artistId = Number(req.query.artistId);
    if (!Number.isInteger(artistId) || artistId <= 0) {
      throw new AppError(400, 'Valid artistId is required');
    }
    const release = req.body as MusicBrainzRelease;
    if (!release?.id || !release?.title) {
      throw new AppError(400, 'Release id and title are required');
    }
    const rgId = release['release-group']?.id ?? null;
    const existing = await catalogRepository.findAlbumByMusicBrainzId(release.id);
    if (existing) {
      if (!existing.cover_art_url) {
        const cover = await coverArtClient.findFrontCover(release.id, rgId);
        if (cover) {
          await catalogRepository.updateAlbumCoverArt(existing.id, cover);
          existing.cover_art_url = cover;
        }
      }
      res.json(toAlbumDto(existing));
      return;
    }

    const artist = await catalogRepository.findArtistById(artistId);
    if (!artist) throw new AppError(404, 'Artist not found');

    const created = await catalogRepository.createAlbum(release.title, release.id, artist.id);
    const cover = await coverArtClient.findFrontCover(release.id, rgId);
    if (cover) {
      await catalogRepository.updateAlbumCoverArt(created.id, cover);
      created.cover_art_url = cover;
    }
    res.json(toAlbumDto(created));
  })
);

catalogRouter.post(
  ['/albums/:musicBrainzId/sync', '/catalog/albums/:musicBrainzId/sync'],
  asyncHandler(async (req: Request, res: Response) => {
    const album = await catalogService.syncAlbum(req.params.musicBrainzId, resolveUsername(req));
    res.json(album);
  })
);

// ──────────────── Artists ────────────────

catalogRouter.get(
  '/artists',
  asyncHandler(async (_req: Request, res: Response) => {
    const artists = await catalogRepository.findAllArtists();
    res.json(artists.map(toArtistDto));
  })
);

catalogRouter.post(
  '/artists',
  asyncHandler(async (req: Request, res: Response) => {
    const body = createArtistSchema.parse(req.body);
    const artist = await catalogRepository.createArtist(body.name, body.musicBrainzId ?? null);
    res.json(toArtistDto(artist));
  })
);

catalogRouter.post(
  '/artists/import',
  asyncHandler(async (req: Request, res: Response) => {
    const { name, musicBrainzId } = req.body as { name?: string; musicBrainzId?: string };
    if (musicBrainzId) {
      const existing = await catalogRepository.findArtistByMbid(musicBrainzId);
      if (existing) {
        res.json(toArtistDto(existing));
        return;
      }
    }
    if (!name?.trim()) throw new AppError(400, 'Artist name is required');
    const created = await catalogRepository.createArtist(name.trim(), musicBrainzId ?? null);
    res.json(toArtistDto(created));
  })
);

catalogRouter.get(
  '/artists/albums',
  asyncHandler(async (req: Request, res: Response) => {
    const artistId = Number(req.query.artistId);
    if (!Number.isInteger(artistId) || artistId <= 0) {
      throw new AppError(400, 'Valid artistId is required');
    }
    const albums = await catalogRepository.findAlbumsByArtistId(artistId);
    res.json(albums.map(toAlbumDto));
  })
);

// ──────────────── Tracks & Quota ────────────────

catalogRouter.get(
  '/tracks',
  asyncHandler(async (req: Request, res: Response) => {
    const albumId = Number(req.query.albumId);
    if (!Number.isInteger(albumId) || albumId <= 0) {
      throw new AppError(400, 'Valid albumId is required');
    }
    const tracks = await playbackService.getTracksForAlbum(albumId);
    res.json(tracks);
  })
);

catalogRouter.get(
  '/tracks/:id/playback',
  asyncHandler(async (req: Request, res: Response) => {
    const trackId = Number(req.params.id);
    if (!Number.isInteger(trackId) || trackId <= 0) throw new AppError(404, 'Track not found');
    const playback = await playbackService.getPlayback(trackId, resolveUsername(req));
    res.json(playback);
  })
);

catalogRouter.put('/tracks/:id/youtube-video-id', (_req: Request, _res: Response) => {
  throw new AppError(403, 'Only dev account can update track video IDs');
});

catalogRouter.post(
  '/tracks/:id/report-restricted',
  asyncHandler(async (req: Request, res: Response) => {
    const trackId = Number(req.params.id);
    if (!Number.isInteger(trackId) || trackId <= 0) {
      res.status(204).end();
      return;
    }
    const playback = await playbackService.reportRestricted(trackId, resolveUsername(req));
    if (playback?.youtubeVideoId) {
      res.json(playback);
      return;
    }
    res.status(204).end();
  })
);

catalogRouter.post(
  '/tracks/import',
  asyncHandler(async (req: Request, res: Response) => {
    const albumId = Number(req.query.albumId);
    const releaseId = typeof req.query.releaseId === 'string' ? req.query.releaseId.trim() : '';
    if (!Number.isInteger(albumId) || albumId <= 0 || !releaseId) {
      throw new AppError(400, 'albumId and releaseId are required');
    }
    const tracks = await playbackService.importTracks(albumId, releaseId);
    res.json(tracks);
  })
);

catalogRouter.get('/catalog/quota', (req: Request, res: Response) => {
  res.json(playbackService.getQuota(resolveClientId(req)));
});

// ──────────────── MusicBrainz & Dataset Search ────────────────

catalogRouter.get(
  '/musicbrainz/albums',
  asyncHandler(async (req: Request, res: Response) => {
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!title) throw new AppError(400, 'Title is required');
    res.json(await catalogService.searchReleasesWithDataset(title));
  })
);

catalogRouter.get(
  '/musicbrainz/artists',
  asyncHandler(async (req: Request, res: Response) => {
    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    if (!name) throw new AppError(400, 'Artist name is required');
    res.json(await catalogService.searchArtistsWithDataset(name));
  })
);

catalogRouter.get(
  '/musicbrainz/artists/:artistId/releases',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await catalogService.getArtistReleasesWithDataset(req.params.artistId));
  })
);

catalogRouter.get(
  '/musicbrainz/artists/:artistId',
  asyncHandler(async (req: Request, res: Response) => {
    const { artistId } = req.params;
    if (artistId.startsWith('yt-art-')) {
      try {
        const decodedName = Buffer.from(artistId.slice(7), 'base64url').toString('utf8');
        res.json({
          id: artistId,
          name: decodedName,
          country: null,
          disambiguation: 'Catalog Artist',
          type: 'Person/Group',
        });
        return;
      } catch {
        // fall through
      }
    }
    const details = await musicBrainzClient.getArtistDetails(artistId);
    if (!details) throw new AppError(404, 'Artist not found');
    res.json(details);
  })
);

catalogRouter.get(
  '/musicbrainz/search',
  asyncHandler(async (req: Request, res: Response) => {
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    const type = typeof req.query.type === 'string' ? req.query.type.toLowerCase() : 'album';
    if (!query.trim()) throw new AppError(400, 'Query is required');

    switch (type) {
      case 'artist':
        res.json(await catalogService.searchArtistsWithDataset(query));
        return;
      case 'artist-releases':
        res.json(await catalogService.getArtistReleasesWithDataset(query));
        return;
      case 'album':
        res.json(await catalogService.searchReleasesWithDataset(query));
        return;
      case 'track':
        res.json(await musicBrainzClient.searchRecordings(query));
        return;
      default:
        throw new AppError(
          400,
          'Unsupported search type. Use artist, album, track, or artist-releases.'
        );
    }
  })
);
