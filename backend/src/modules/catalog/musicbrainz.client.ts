import { redis } from '../../config/redis';

export interface MusicBrainzArtist {
  id: string;
  name: string;
  country?: string | null;
  disambiguation?: string | null;
  type?: string | null;
}

export interface MusicBrainzArtistCredit {
  name?: string;
  artist?: { id?: string; name?: string };
}

export interface MusicBrainzReleaseGroup {
  id?: string;
  title?: string;
  'primary-type'?: string;
  'secondary-types'?: string[];
  'first-release-date'?: string;
  disambiguation?: string;
  releases?: MusicBrainzRelease[];
}

export interface MusicBrainzRelease {
  id: string;
  title: string;
  date?: string;
  country?: string;
  status?: string;
  score?: number;
  'track-count'?: number;
  'artist-credit'?: MusicBrainzArtistCredit[];
  'release-group'?: MusicBrainzReleaseGroup;
}

export interface MusicBrainzRecording {
  id: string;
  title: string;
  length?: number;
  score?: number;
  relations?: Array<{ url?: { resource?: string } }>;
  'artist-credit'?: MusicBrainzArtistCredit[];
  releases?: MusicBrainzRelease[];
}

export interface MusicBrainzTrack {
  id?: string;
  title?: string;
  length?: number;
  recording?: MusicBrainzRecording;
}

export interface MusicBrainzMedia {
  tracks?: MusicBrainzTrack[];
}

export interface MusicBrainzReleaseDetails {
  id: string;
  title: string;
  'artist-credit'?: MusicBrainzArtistCredit[];
  'release-group'?: MusicBrainzReleaseGroup;
  media?: MusicBrainzMedia[];
}

const MB_BASE_URL = 'https://musicbrainz.org/ws/2';
const COVER_ART_BASE_URL = 'https://coverartarchive.org';
const MB_USER_AGENT = 'AficioMusic/1.0.0 (https://github.com/aficio/aficio)';
const CACHE_TTL_SECONDS = 3600;
const MIN_REQUEST_INTERVAL_MS = 1000;

let queueTail: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

function enqueueThrottled<T>(task: () => Promise<T>): Promise<T> {
  const run = queueTail.then(async () => {
    const elapsed = Date.now() - lastRequestAt;
    if (elapsed < MIN_REQUEST_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, MIN_REQUEST_INTERVAL_MS - elapsed));
    }
    lastRequestAt = Date.now();
    return task();
  });
  queueTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function fetchJsonWithRetry<T>(url: string, headers: Record<string, string>): Promise<T | null> {
  let backoff = 1000;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await enqueueThrottled(() =>
        fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
      );
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, backoff));
      backoff *= 2;
    }
  }
  return null;
}

async function withRedisCache<T>(cacheKey: string, loader: () => Promise<T>): Promise<T> {
  if (redis) {
    try {
      if (redis.status === 'wait') await redis.connect();
      const cached = await redis.get(cacheKey);
      if (cached) return JSON.parse(cached) as T;
    } catch {
      // ignore cache read failure
    }
  }
  const value = await loader();
  if (redis && value != null) {
    try {
      await redis.set(cacheKey, JSON.stringify(value), 'EX', CACHE_TTL_SECONDS);
    } catch {
      // ignore cache write failure
    }
  }
  return value;
}

function cleanLucene(input: string): string {
  return input.trim().replace(/"/g, '\\"');
}

function buildReleaseLuceneQuery(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return 'status:official';
  if (trimmed.includes('release:') || trimmed.includes('artist:')) return trimmed;

  const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(trimmed);
  if (byMatch) {
    const album = cleanLucene(byMatch[1]);
    const artist = cleanLucene(byMatch[2]);
    return `(release:"${album}" OR release:${album}) AND (artist:"${artist}" OR artist:${artist})`;
  }

  if (trimmed.includes(' - ')) {
    const [p1, p2] = trimmed.split(/\s+-\s+/, 2).map(cleanLucene);
    return `((release:"${p2}" AND artist:"${p1}") OR (release:"${p1}" AND artist:"${p2}"))`;
  }

  const cleaned = cleanLucene(trimmed);
  const words = cleaned.split(/\s+/);
  if (words.length >= 2) {
    const firstWord = words[0];
    const rest = cleaned.slice(firstWord.length).trim();
    const lastWord = words[words.length - 1];
    const firstWords = cleaned.slice(0, cleaned.length - lastWord.length).trim();
    return `((release:"${cleaned}"^4) OR (release:"${firstWord}" AND artist:"${rest}"^3) OR (artist:"${firstWords}" AND release:"${lastWord}"^3) OR ("${cleaned}"^2) OR (${words.join(' AND ')}))`;
  }
  return `(release:"${cleaned}"^3 OR release:${cleaned}*^2 OR "${cleaned}")`;
}

function extractYear(dateStr?: string): number {
  if (!dateStr) return 9999;
  const match = /\b(19\d\d|20\d\d)\b/.exec(dateStr);
  return match ? Number(match[1]) : 9999;
}

export const musicBrainzClient = {
  async searchArtists(name: string): Promise<{ count: number; artists: MusicBrainzArtist[] }> {
    return withRedisCache(`mb:artists:${name.toLowerCase()}`, async () => {
      const q = cleanLucene(name);
      const lucene = q.includes(':') ? q : `artist:"${q}" OR artist:${q}`;
      const url = `${MB_BASE_URL}/artist?query=${encodeURIComponent(lucene)}&fmt=json&limit=20`;
      const data = await fetchJsonWithRetry<{ count?: number; artists?: MusicBrainzArtist[] }>(url, {
        'User-Agent': MB_USER_AGENT,
        Accept: 'application/json',
      });
      return { count: data?.count ?? 0, artists: data?.artists ?? [] };
    });
  },

  async searchReleases(title: string): Promise<{ count: number; releases: MusicBrainzRelease[] }> {
    return withRedisCache(`mb:releases:${title.toLowerCase()}`, async () => {
      const lucene = buildReleaseLuceneQuery(title);
      const url = `${MB_BASE_URL}/release?query=${encodeURIComponent(lucene)}&fmt=json&limit=25`;
      const data = await fetchJsonWithRetry<{ count?: number; releases?: MusicBrainzRelease[] }>(
        url,
        { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' }
      );
      const queryLower = title.toLowerCase();
      const valid = (data?.releases ?? []).filter(
        (rel) => rel.title?.trim() && (rel['track-count'] == null || rel['track-count'] > 0)
      );
      valid.sort((a, b) => {
        const offA = a.status?.toLowerCase() === 'official';
        const offB = b.status?.toLowerCase() === 'official';
        const scoreA = a.score ?? 0;
        const scoreB = b.score ?? 0;
        if (offA && !offB && scoreA >= 80) return -1;
        if (!offA && offB && scoreB >= 80) return 1;
        if (scoreA !== scoreB) return scoreB - scoreA;
        const yA = extractYear(a.date ?? a['release-group']?.['first-release-date']);
        const yB = extractYear(b.date ?? b['release-group']?.['first-release-date']);
        if (yA !== yB) return yA - yB;
        const amA = (a['artist-credit'] ?? []).some(
          (ac) => ac.name && queryLower.includes(ac.name.toLowerCase())
        );
        const amB = (b['artist-credit'] ?? []).some(
          (ac) => ac.name && queryLower.includes(ac.name.toLowerCase())
        );
        if (amA !== amB) return amA ? -1 : 1;
        const mkt = new Set(['GB', 'US', 'XW', 'XE']);
        const mA = mkt.has((a.country ?? '').toUpperCase());
        const mB = mkt.has((b.country ?? '').toUpperCase());
        return mA === mB ? 0 : mA ? -1 : 1;
      });
      return { count: data?.count ?? valid.length, releases: valid };
    });
  },

  async getReleaseDetails(releaseId: string): Promise<MusicBrainzReleaseDetails | null> {
    return withRedisCache(`mb:release:${releaseId}`, async () => {
      const url = `${MB_BASE_URL}/release/${encodeURIComponent(releaseId)}?inc=recordings+artist-credits+release-groups&fmt=json`;
      const details = await fetchJsonWithRetry<MusicBrainzReleaseDetails>(url, {
        'User-Agent': MB_USER_AGENT,
        Accept: 'application/json',
      });
      if (details) return details;

      const rgUrl = `${MB_BASE_URL}/release-group/${encodeURIComponent(releaseId)}?inc=releases&fmt=json`;
      const rg = await fetchJsonWithRetry<MusicBrainzReleaseGroup>(rgUrl, {
        'User-Agent': MB_USER_AGENT,
        Accept: 'application/json',
      });
      const releases = rg?.releases ?? [];
      if (!releases.length) return null;

      const canonical = [...releases].sort((a, b) => {
        const offA = a.status?.toLowerCase() === 'official';
        const offB = b.status?.toLowerCase() === 'official';
        if (offA !== offB) return offA ? -1 : 1;
        const mkt = new Set(['US', 'GB', 'XW', 'XE']);
        const mA = mkt.has((a.country ?? '').toUpperCase());
        const mB = mkt.has((b.country ?? '').toUpperCase());
        return mA === mB ? 0 : mA ? -1 : 1;
      })[0];

      if (!canonical?.id) return null;
      return fetchJsonWithRetry<MusicBrainzReleaseDetails>(
        `${MB_BASE_URL}/release/${encodeURIComponent(canonical.id)}?inc=recordings+artist-credits+release-groups&fmt=json`,
        { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' }
      );
    });
  },

  async getArtistDetails(artistMbid: string): Promise<MusicBrainzArtist | null> {
    return withRedisCache(`mb:artist:${artistMbid}`, async () => {
      const url = `${MB_BASE_URL}/artist/${encodeURIComponent(artistMbid)}?fmt=json`;
      return fetchJsonWithRetry<MusicBrainzArtist>(url, {
        'User-Agent': MB_USER_AGENT,
        Accept: 'application/json',
      });
    });
  },

  async getArtistReleases(
    artistMbid: string
  ): Promise<{ count: number; releases: MusicBrainzRelease[] }> {
    return withRedisCache(`mb:artist-releases:${artistMbid}`, async () => {
      const clean = cleanLucene(artistMbid);
      const lucene = `arid:${clean} AND (primarytype:album OR primarytype:single OR primarytype:ep) AND status:official`;
      const page1Url = `${MB_BASE_URL}/release?query=${encodeURIComponent(lucene)}&fmt=json&offset=0&limit=100`;
      const page1 = await fetchJsonWithRetry<{ count?: number; releases?: MusicBrainzRelease[] }>(
        page1Url,
        { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' }
      );
      const releases = page1?.releases ?? [];
      return { count: releases.length, releases };
    });
  },

  async searchRecordings(
    title: string
  ): Promise<{ count: number; recordings: MusicBrainzRecording[] }> {
    return withRedisCache(`mb:recordings:${title.toLowerCase()}`, async () => {
      const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(title.trim());
      const lucene = byMatch
        ? `(recording:"${cleanLucene(byMatch[1])}" OR recording:${cleanLucene(byMatch[1])}) AND (artist:"${cleanLucene(byMatch[2])}" OR artist:${cleanLucene(byMatch[2])})`
        : `(recording:"${cleanLucene(title)}"^2 OR recording:${cleanLucene(title)})`;
      const url = `${MB_BASE_URL}/recording?query=${encodeURIComponent(lucene)}&fmt=json&limit=20`;
      const data = await fetchJsonWithRetry<{ count?: number; recordings?: MusicBrainzRecording[] }>(
        url,
        { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' }
      );
      return { count: data?.count ?? 0, recordings: data?.recordings ?? [] };
    });
  },

  async getRecordingDetails(recordingMbid: string): Promise<MusicBrainzRecording | null> {
    return withRedisCache(`mb:recording:${recordingMbid}`, async () => {
      const url = `${MB_BASE_URL}/recording/${encodeURIComponent(recordingMbid)}?inc=url-rels&fmt=json`;
      return fetchJsonWithRetry<MusicBrainzRecording>(url, {
        'User-Agent': MB_USER_AGENT,
        Accept: 'application/json',
      });
    });
  },
};

export const coverArtClient = {
  async findFrontCover(releaseId?: string | null, releaseGroupId?: string | null): Promise<string | null> {
    if (releaseGroupId?.trim()) {
      const url = await fetchCover(`${COVER_ART_BASE_URL}/release-group/${encodeURIComponent(releaseGroupId)}`);
      if (url) return url;
    }
    if (releaseId?.trim()) {
      const url = await fetchCover(`${COVER_ART_BASE_URL}/release/${encodeURIComponent(releaseId)}`);
      if (url) return url;
      if (!releaseGroupId) {
        const rgFallback = await fetchCover(
          `${COVER_ART_BASE_URL}/release-group/${encodeURIComponent(releaseId)}`
        );
        if (rgFallback) return rgFallback;
      }
    }
    return null;
  },
};

async function fetchCover(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Aficio/0.0.1 (contact@example.com)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      images?: Array<{ front?: boolean; image?: string; thumbnails?: { large?: string } }>;
    };
    const front = data.images?.find((img) => img.front);
    let chosen = front?.thumbnails?.large || front?.image || null;
    if (chosen && chosen.startsWith('http://')) {
      chosen = `https://${chosen.slice(7)}`;
    }
    return chosen;
  } catch {
    return null;
  }
}
