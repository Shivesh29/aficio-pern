import { catalogPool } from '../../config/db';

export interface ArtistRow {
  id: number;
  name: string;
  music_brainz_id: string | null;
}

export interface AlbumJoinedRow {
  id: number;
  title: string;
  music_brainz_id: string | null;
  cover_art_url: string | null;
  youtube_playlist_id: string | null;
  artist_id: number | null;
  artist_name: string | null;
  artist_mbid: string | null;
}

export interface TrackRow {
  id: number;
  music_brainz_id: string | null;
  title: string;
  position: number | null;
  length_milliseconds: number | null;
  album_id: number;
  youtube_video_id: string | null;
}

export interface YoutubeCatalogRow {
  song_id: string;
  title: string;
  artist?: string;
  album?: string | null;
  duration: number | null;
}

const ALBUM_SELECT = `
  SELECT a.id, a.title, a.music_brainz_id, a.cover_art_url, a.youtube_playlist_id,
         ar.id AS artist_id, ar.name AS artist_name, ar.music_brainz_id AS artist_mbid
  FROM album a
  LEFT JOIN artist ar ON ar.id = a.artist_id
`;

function mapAlbum(row: AlbumJoinedRow): AlbumJoinedRow {
  return {
    ...row,
    id: Number(row.id),
    artist_id: row.artist_id != null ? Number(row.artist_id) : null,
  };
}

function mapTrack(row: TrackRow): TrackRow {
  return {
    ...row,
    id: Number(row.id),
    album_id: Number(row.album_id),
    position: row.position != null ? Number(row.position) : null,
    length_milliseconds: row.length_milliseconds != null ? Number(row.length_milliseconds) : null,
  };
}

export const catalogRepository = {
  async findAlbums(syncedOnly: boolean, limit: number): Promise<AlbumJoinedRow[]> {
    const where = syncedOnly
      ? `WHERE a.youtube_playlist_id IS NOT NULL AND a.youtube_playlist_id <> ''`
      : '';
    const { rows } = await catalogPool.query<AlbumJoinedRow>(
      `${ALBUM_SELECT} ${where} ORDER BY a.id ASC LIMIT $1`,
      [limit]
    );
    return rows.map(mapAlbum);
  },

  async findUserHistoryAlbums(
    username: string,
    syncedOnly: boolean,
    limit: number
  ): Promise<AlbumJoinedRow[]> {
    const syncFilter = syncedOnly ? 'AND h.synced = true' : '';
    const { rows } = await catalogPool.query<AlbumJoinedRow>(
      `SELECT DISTINCT ON (a.id)
         a.id, a.title, a.music_brainz_id, a.cover_art_url, a.youtube_playlist_id,
         ar.id AS artist_id, ar.name AS artist_name, ar.music_brainz_id AS artist_mbid,
         h.played_at
       FROM user_album_history h
       JOIN album a ON a.id = h.album_id
       LEFT JOIN artist ar ON ar.id = a.artist_id
       WHERE LOWER(h.username) = LOWER($1) ${syncFilter}
       ORDER BY a.id, h.played_at DESC`,
      [username]
    );
    rows.sort((a, b) => {
      const ta = new Date((a as unknown as { played_at: string }).played_at).getTime();
      const tb = new Date((b as unknown as { played_at: string }).played_at).getTime();
      return tb - ta;
    });
    return rows.slice(0, limit).map(mapAlbum);
  },

  async findAlbumById(id: number): Promise<AlbumJoinedRow | null> {
    const { rows } = await catalogPool.query<AlbumJoinedRow>(
      `${ALBUM_SELECT} WHERE a.id = $1 LIMIT 1`,
      [id]
    );
    return rows[0] ? mapAlbum(rows[0]) : null;
  },

  async findAlbumByMusicBrainzId(mbid: string): Promise<AlbumJoinedRow | null> {
    const { rows } = await catalogPool.query<AlbumJoinedRow>(
      `${ALBUM_SELECT} WHERE a.music_brainz_id = $1 ORDER BY a.id ASC LIMIT 1`,
      [mbid]
    );
    return rows[0] ? mapAlbum(rows[0]) : null;
  },

  async findAlbumsByArtistId(artistId: number): Promise<AlbumJoinedRow[]> {
    const { rows } = await catalogPool.query<AlbumJoinedRow>(
      `${ALBUM_SELECT} WHERE a.artist_id = $1 ORDER BY a.id ASC`,
      [artistId]
    );
    return rows.map(mapAlbum);
  },

  async searchLocalAlbumsByTitle(query: string): Promise<AlbumJoinedRow[]> {
    const { rows } = await catalogPool.query<AlbumJoinedRow>(
      `${ALBUM_SELECT} WHERE LOWER(a.title) LIKE LOWER('%' || $1 || '%') ORDER BY a.id ASC LIMIT 30`,
      [query]
    );
    return rows.map(mapAlbum);
  },

  async updateAlbumCoverArt(albumId: number, coverArtUrl: string | null): Promise<void> {
    await catalogPool.query('UPDATE album SET cover_art_url = $1 WHERE id = $2', [
      coverArtUrl,
      albumId,
    ]);
  },

  async updateAlbumMusicBrainzId(albumId: number, mbid: string): Promise<void> {
    await catalogPool.query('UPDATE album SET music_brainz_id = $1 WHERE id = $2', [mbid, albumId]);
  },

  async clearAlbumPlaylistId(albumId: number): Promise<void> {
    await catalogPool.query('UPDATE album SET youtube_playlist_id = NULL WHERE id = $1', [albumId]);
  },

  async createAlbum(title: string, musicBrainzId: string | null, artistId: number): Promise<AlbumJoinedRow> {
    const { rows } = await catalogPool.query<{ id: number }>(
      'INSERT INTO album (title, music_brainz_id, artist_id) VALUES ($1, $2, $3) RETURNING id',
      [title, musicBrainzId, artistId]
    );
    const created = await this.findAlbumById(Number(rows[0].id));
    if (!created) throw new Error('Failed to load newly created album');
    return created;
  },

  async findAllArtists(): Promise<ArtistRow[]> {
    const { rows } = await catalogPool.query<ArtistRow>('SELECT id, name, music_brainz_id FROM artist ORDER BY id ASC');
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  },

  async findArtistById(id: number): Promise<ArtistRow | null> {
    const { rows } = await catalogPool.query<ArtistRow>(
      'SELECT id, name, music_brainz_id FROM artist WHERE id = $1 LIMIT 1',
      [id]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id) } : null;
  },

  async findArtistByMbid(mbid: string): Promise<ArtistRow | null> {
    const { rows } = await catalogPool.query<ArtistRow>(
      'SELECT id, name, music_brainz_id FROM artist WHERE music_brainz_id = $1 ORDER BY id ASC LIMIT 1',
      [mbid]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id) } : null;
  },

  async findAllArtistsByMbid(mbid: string): Promise<ArtistRow[]> {
    const { rows } = await catalogPool.query<ArtistRow>(
      'SELECT id, name, music_brainz_id FROM artist WHERE music_brainz_id = $1 ORDER BY id ASC',
      [mbid]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  },

  async findArtistByName(name: string): Promise<ArtistRow | null> {
    const { rows } = await catalogPool.query<ArtistRow>(
      'SELECT id, name, music_brainz_id FROM artist WHERE name = $1 ORDER BY id ASC LIMIT 1',
      [name]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id) } : null;
  },

  async createArtist(name: string, musicBrainzId: string | null): Promise<ArtistRow> {
    const { rows } = await catalogPool.query<ArtistRow>(
      'INSERT INTO artist (name, music_brainz_id) VALUES ($1, $2) RETURNING id, name, music_brainz_id',
      [name, musicBrainzId]
    );
    return { ...rows[0], id: Number(rows[0].id) };
  },

  async findTracksByAlbumId(albumId: number): Promise<TrackRow[]> {
    const { rows } = await catalogPool.query<TrackRow>(
      `SELECT id, music_brainz_id, title, "position", length_milliseconds, album_id, youtube_video_id
       FROM track
       WHERE album_id = $1
       ORDER BY "position" ASC NULLS LAST, id ASC`,
      [albumId]
    );
    return rows.map(mapTrack);
  },

  async countTracksByAlbumId(albumId: number): Promise<number> {
    const { rows } = await catalogPool.query<{ cnt: string }>(
      'SELECT COUNT(*) AS cnt FROM track WHERE album_id = $1',
      [albumId]
    );
    return Number(rows[0]?.cnt ?? 0);
  },

  async findTrackWithAlbum(trackId: number): Promise<{
    track: TrackRow;
    album: AlbumJoinedRow | null;
  } | null> {
    const { rows } = await catalogPool.query<TrackRow>(
      `SELECT id, music_brainz_id, title, "position", length_milliseconds, album_id, youtube_video_id
       FROM track WHERE id = $1 LIMIT 1`,
      [trackId]
    );
    if (!rows[0]) return null;
    const track = mapTrack(rows[0]);
    const album = await this.findAlbumById(track.album_id);
    return { track, album };
  },

  async insertTracks(
    tracks: Array<{
      musicBrainzId: string | null;
      title: string;
      position: number;
      lengthMilliseconds: number | null;
      albumId: number;
      youtubeVideoId?: string | null;
    }>
  ): Promise<TrackRow[]> {
    if (!tracks.length) return [];
    const client = await catalogPool.connect();
    try {
      await client.query('BEGIN');
      const created: TrackRow[] = [];
      for (const t of tracks) {
        const { rows } = await client.query<TrackRow>(
          `INSERT INTO track (music_brainz_id, title, "position", length_milliseconds, album_id, youtube_video_id)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, music_brainz_id, title, "position", length_milliseconds, album_id, youtube_video_id`,
          [t.musicBrainzId, t.title, t.position, t.lengthMilliseconds, t.albumId, t.youtubeVideoId ?? null]
        );
        created.push(mapTrack(rows[0]));
      }
      await client.query('COMMIT');
      return created;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async deleteTracksByIds(ids: number[]): Promise<void> {
    if (!ids.length) return;
    await catalogPool.query('DELETE FROM track WHERE id = ANY($1::bigint[])', [ids]);
  },

  async deleteTracksByAlbumId(albumId: number): Promise<void> {
    await catalogPool.query('DELETE FROM track WHERE album_id = $1', [albumId]);
  },

  async updateTrackYoutubeVideoId(trackId: number, youtubeVideoId: string | null): Promise<void> {
    await catalogPool.query('UPDATE track SET youtube_video_id = $1 WHERE id = $2', [
      youtubeVideoId,
      trackId,
    ]);
  },

  async updateTrackPositionAndVideo(
    trackId: number,
    position: number,
    youtubeVideoId: string | null
  ): Promise<void> {
    await catalogPool.query(
      'UPDATE track SET "position" = $1, youtube_video_id = $2 WHERE id = $3',
      [position, youtubeVideoId, trackId]
    );
  },

  async clearBadVideoIdOnAlbumTracks(albumId: number, badVideoId: string): Promise<void> {
    await catalogPool.query(
      'UPDATE track SET youtube_video_id = NULL WHERE album_id = $1 AND youtube_video_id = $2',
      [albumId, badVideoId]
    );
  },

  async upsertUserAlbumHistory(username: string, albumId: number, synced: boolean): Promise<void> {
    await catalogPool.query(
      `INSERT INTO user_album_history (username, album_id, played_at, synced)
       VALUES ($1, $2, NOW(), $3)
       ON CONFLICT (username, album_id)
       DO UPDATE SET played_at = NOW(), synced = (user_album_history.synced OR EXCLUDED.synced)`,
      [username.toLowerCase(), albumId, synced]
    );
  },

  async purgeYoutubeCatalogSong(songId: string): Promise<void> {
    await catalogPool.query('DELETE FROM youtube_catalog WHERE song_id = $1', [songId]);
  },

  async queryYoutubeCatalogExactAlbum(
    artist: string,
    album: string,
    cleanAlbum: string
  ): Promise<YoutubeCatalogRow[]> {
    const { rows } = await catalogPool.query<YoutubeCatalogRow>(
      `SELECT song_id, title, duration
       FROM youtube_catalog
       WHERE LOWER(artist) = LOWER($1)
         AND (LOWER(album) = LOWER($2) OR LOWER(album) = LOWER($3))
       ORDER BY title`,
      [artist, album, cleanAlbum]
    );
    return rows;
  },

  async queryYoutubeCatalogPrefixAlbum(
    artist: string,
    albumTitle: string,
    cleanAlbum: string
  ): Promise<YoutubeCatalogRow[]> {
    const { rows } = await catalogPool.query<YoutubeCatalogRow>(
      `SELECT song_id, title, duration, album
       FROM youtube_catalog
       WHERE LOWER(artist) = LOWER($1)
         AND (
           LOWER(album) = LOWER($2)
           OR LOWER(album) = LOWER($3)
           OR LOWER(album) LIKE LOWER($2) || ' (%'
           OR LOWER(album) LIKE LOWER($2) || ' - %'
           OR LOWER(album) LIKE LOWER($2) || ':%'
           OR LOWER(album) LIKE LOWER($2) || ' [%'
           OR LOWER(album) LIKE LOWER($3) || ' (%'
           OR LOWER(album) LIKE LOWER($3) || ' - %'
         )
       ORDER BY (CASE WHEN LOWER(album) = LOWER($2) THEN 0 ELSE 1 END), duration DESC`,
      [artist, albumTitle, cleanAlbum]
    );
    return rows;
  },

  async queryYoutubeCatalogDistinctAlbumsByArtist(artist: string): Promise<string[]> {
    const { rows } = await catalogPool.query<{ album: string | null }>(
      'SELECT DISTINCT album FROM youtube_catalog WHERE LOWER(artist) = LOWER($1)',
      [artist]
    );
    return rows.map((r) => r.album).filter((a): a is string => Boolean(a && a.trim()));
  },

  async queryYoutubeCatalogByArtistAndAlbums(
    artist: string,
    albums: string[]
  ): Promise<YoutubeCatalogRow[]> {
    if (!albums.length) return [];
    const { rows } = await catalogPool.query<YoutubeCatalogRow>(
      `SELECT song_id, title, duration, album
       FROM youtube_catalog
       WHERE LOWER(artist) = LOWER($1) AND album = ANY($2::text[])
       ORDER BY duration DESC`,
      [artist, albums]
    );
    return rows;
  },

  async queryYoutubeCatalogDistinctArtistsLike(artistName: string, prefix: string): Promise<string[]> {
    const { rows } = await catalogPool.query<{ artist: string }>(
      `SELECT DISTINCT artist
       FROM youtube_catalog
       WHERE LOWER(artist) LIKE LOWER($1) OR LOWER(artist) LIKE LOWER($2)
       LIMIT 30`,
      [artistName, prefix]
    );
    return rows.map((r) => r.artist);
  },

  async queryYoutubeCatalogArtistAlbumCounts(
    artist: string
  ): Promise<Array<{ album: string; track_count: number }>> {
    const { rows } = await catalogPool.query<{ album: string; track_count: string }>(
      `SELECT album, COUNT(*) AS track_count
       FROM youtube_catalog
       WHERE LOWER(artist) = LOWER($1)
       GROUP BY album`,
      [artist]
    );
    return rows
      .filter((r) => r.album?.trim())
      .map((r) => ({ album: r.album, track_count: Number(r.track_count) }));
  },

  async searchYoutubeCatalogAlbums(
    query: string
  ): Promise<Array<{ artist: string; album: string; track_count: number }>> {
    const clean = query.trim().replace(/\s+/g, ' ');
    const lower = clean.toLowerCase();
    const likePattern = `%${lower}%`;
    const prefixPattern = `${lower}%`;
    const altLikePattern = lower.startsWith('the ')
      ? `%${lower.slice(4).trim()}%`
      : `%the ${lower}%`;

    const { rows } = await catalogPool.query<{
      artist: string;
      album: string;
      track_count: string;
    }>(
      `SELECT artist, album, COUNT(*) AS track_count
       FROM youtube_catalog
       WHERE LOWER(album) LIKE $1
          OR LOWER(artist) LIKE $1
          OR (LOWER(artist) || ' ' || LOWER(album)) LIKE $1
          OR (LOWER(album) || ' ' || LOWER(artist)) LIKE $1
          OR LOWER(album) LIKE $2
          OR LOWER(artist) LIKE $2
       GROUP BY artist, album
       ORDER BY
         CASE
           WHEN LOWER(album) = $3 THEN 0
           WHEN LOWER(artist) = $3 THEN 1
           WHEN LOWER(album) LIKE $4 THEN 2
           WHEN LOWER(artist) LIKE $4 THEN 3
           WHEN LOWER(album) LIKE $1 THEN 4
           ELSE 5
         END,
         COUNT(*) DESC
       LIMIT 50`,
      [likePattern, altLikePattern, lower, prefixPattern]
    );

    const mapped = rows.map((r) => ({
      artist: r.artist,
      album: r.album,
      track_count: Number(r.track_count),
    }));

    const tokens = lower.replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (mapped.length < 10 && tokens.length >= 2) {
      const clauses = tokens.map((_, idx) => `(LOWER(artist) || ' ' || LOWER(album)) LIKE $${idx + 1}`);
      const params = tokens.map((t) => `%${t}%`);
      const tokenRes = await catalogPool.query<{
        artist: string;
        album: string;
        track_count: string;
      }>(
        `SELECT artist, album, COUNT(*) AS track_count
         FROM youtube_catalog
         WHERE ${clauses.join(' AND ')}
         GROUP BY artist, album
         ORDER BY COUNT(*) DESC
         LIMIT 30`,
        params
      );
      const seen = new Set(mapped.map((r) => `${r.artist.toLowerCase()}::${r.album.toLowerCase()}`));
      for (const r of tokenRes.rows) {
        const key = `${r.artist.toLowerCase()}::${r.album.toLowerCase()}`;
        if (seen.add(key)) {
          mapped.push({
            artist: r.artist,
            album: r.album,
            track_count: Number(r.track_count),
          });
        }
      }
    }

    return mapped;
  },

  async searchYoutubeCatalogArtists(query: string): Promise<string[]> {
    const lower = query.trim().replace(/\s+/g, ' ').toLowerCase();
    const likePattern = `%${lower}%`;
    const prefixPattern = `${lower}%`;
    const altLikePattern = lower.startsWith('the ')
      ? `%${lower.slice(4).trim()}%`
      : `%the ${lower}%`;

    const { rows } = await catalogPool.query<{ artist: string }>(
      `SELECT DISTINCT artist
       FROM youtube_catalog
       WHERE LOWER(artist) LIKE $1 OR LOWER(artist) LIKE $2
       ORDER BY
         CASE
           WHEN LOWER(artist) = $3 THEN 0
           WHEN LOWER(artist) LIKE $4 THEN 1
           WHEN LOWER(artist) LIKE $1 THEN 2
           ELSE 3
         END,
         artist ASC
       LIMIT 25`,
      [likePattern, altLikePattern, lower, prefixPattern]
    );
    return rows.map((r) => r.artist);
  },

  async hasArtistInYoutubeCatalog(variants: string[]): Promise<boolean> {
    if (!variants.length) return false;
    const lowered = variants.map((v) => v.trim().toLowerCase()).filter(Boolean);
    const { rowCount } = await catalogPool.query(
      'SELECT 1 FROM youtube_catalog WHERE LOWER(artist) = ANY($1::text[]) LIMIT 1',
      [lowered]
    );
    return (rowCount ?? 0) > 0;
  },

  async findSongByArtistAndTitle(
    artist: string,
    title: string,
    albumTitle: string
  ): Promise<string | null> {
    const exact = await catalogPool.query<{ song_id: string }>(
      `SELECT song_id FROM youtube_catalog
       WHERE LOWER(artist) = LOWER($1) AND LOWER(title) = LOWER($2)
       ORDER BY (CASE WHEN $3 <> '' AND LOWER(album) = LOWER($3) THEN 0 ELSE 1 END), duration DESC
       LIMIT 1`,
      [artist, title, albumTitle]
    );
    if (exact.rows[0]?.song_id) return exact.rows[0].song_id.trim();

    const pattern = await catalogPool.query<{ song_id: string }>(
      `SELECT song_id FROM youtube_catalog
       WHERE LOWER(artist) = LOWER($1)
         AND (
           LOWER(title) LIKE LOWER($2) || ' (%'
           OR LOWER(title) LIKE LOWER($2) || ' - %'
           OR LOWER(title) LIKE '% / ' || LOWER($2) || '%'
           OR LOWER(title) LIKE '%' || LOWER($2) || ' / %'
         )
       ORDER BY (CASE WHEN $3 <> '' AND LOWER(album) = LOWER($3) THEN 0 ELSE 1 END), duration DESC
       LIMIT 1`,
      [artist, title, albumTitle]
    );
    return pattern.rows[0]?.song_id?.trim() ?? null;
  },
};
