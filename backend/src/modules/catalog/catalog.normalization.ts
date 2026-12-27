const REGIONAL_STOP_WORDS = /\b(da|de|di|wala|wali|wale|ve|we|ni|jeha|jehi|nu|te)\b/gi;

export function isLiveOrAcousticTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  return /\b(live|unplugged|acoustic|tour|concert|session|bbc|mtv|tiny desk)\b/i.test(title);
}

export function cleanTrackTitle(title: string | null | undefined): string {
  if (!title || !title.trim()) return 'Untitled Track';
  let s = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[‐‑–—]/g, '-');
  s = s.replace(/['’`]/g, "'");
  s = s.replace(
    /\s*[\[\(].*?(remaster|deluxe|bonus|version|edition|mono|stereo|anniversary|feat\.|ft\.).*?[\]\)]/gi,
    ''
  );
  s = s.replace(/\s*-\s*(remaster(ed)?|deluxe|bonus track).*$/i, '');
  s = s.trim();
  return s || title.trim();
}

export function cleanAlbumTitle(title: string | null | undefined): string {
  if (!title || !title.trim()) return '';
  let s = title.replace(
    /[\(\[\{].*?(anniversary|deluxe|remaster|expanded|edition|reissue|bonus|special|box\s*set|version|taylor's\s*version).*?[\)\]\}]/gi,
    ''
  );
  s = s.replace(
    /\s*-\s*(anniversary|deluxe|remaster|expanded|edition|reissue|bonus|special|version).*/i,
    ''
  );
  return s.trim();
}

export function normalizeTitle(title: string | null | undefined): string {
  if (!title || !title.trim()) return '';
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeAlphaNumeric(input: string): string {
  return input.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

export function isAlbumMatch(title1: string | null | undefined, title2: string | null | undefined): boolean {
  if (!title1 || !title2) return false;
  const c1 = cleanAlbumTitle(title1).toLowerCase().trim();
  const c2 = cleanAlbumTitle(title2).toLowerCase().trim();
  if (c1 === c2) return true;

  const a1 = normalizeAlphaNumeric(c1);
  const a2 = normalizeAlphaNumeric(c2);
  if (a1 && a1 === a2) return true;

  const s1 = a1.startsWith('the') && a1.length > 3 ? a1.slice(3) : a1;
  const s2 = a2.startsWith('the') && a2.length > 3 ? a2.slice(3) : a2;
  if (s1 && s1 === s2) return true;

  if (a1.length >= 4 && a2.length >= 4) {
    if (a1.startsWith(a2) || a2.startsWith(a1) || a1.includes(a2) || a2.includes(a1)) return true;
  }
  if (s1.length >= 4 && s2.length >= 4) {
    if (s1.startsWith(s2) || s2.startsWith(s1) || s1.includes(s2) || s2.includes(s1)) return true;
  }
  return false;
}

export function phoneticNormalize(input: string | null | undefined): string {
  if (!input) return '';
  let s = input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[‐‑–—]/g, '-').replace(/['’`]/g, '').toLowerCase();
  s = s.replace(
    /\s*[\[\(].*?(remaster|deluxe|bonus|version|edition|mono|stereo|anniversary|feat\.|ft\.).*?[\]\)]/gi,
    ' '
  );
  s = s.replace(/\s*-\s*(remaster(ed)?|deluxe|bonus track).*$/i, ' ');
  s = s.replace(REGIONAL_STOP_WORDS, ' ');
  s = s.replace(/z/g, 'j').replace(/q/g, 'k').replace(/w/g, 'v');
  s = s.replace(/([bdgkj])h/g, '$1');
  s = s.replace(/aa+/g, 'a').replace(/ee+|ii+/g, 'i').replace(/oo+|uu+/g, 'u');
  s = s.replace(/([b-df-hj-np-tv-z])\1+/g, '$1');
  s = s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return s;
}

function levenshteinDistance(a: string, b: string): number {
  const costs = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    costs[0] = i;
    let nw = i - 1;
    for (let j = 1; j <= b.length; j++) {
      const cj = Math.min(1 + Math.min(costs[j], costs[j - 1]), a[i - 1] === b[j - 1] ? nw : nw + 1);
      nw = costs[j];
      costs[j] = cj;
    }
  }
  return costs[b.length];
}

export function calculateStringSimilarity(s1: string | null, s2: string | null): number {
  if (s1 == null || s2 == null) return 0;
  if (s1 === s2) return 1;
  if (!s1.length || !s2.length) return 0;
  const maxLen = Math.max(s1.length, s2.length);
  return 1 - levenshteinDistance(s1, s2) / maxLen;
}

export function isArtistMatch(name1: string | null | undefined, name2: string | null | undefined): boolean {
  if (!name1 || !name2) return false;
  const s1 = name1.trim();
  const s2 = name2.trim();
  if (s1.toLowerCase() === s2.toLowerCase()) return true;

  const a1 = normalizeAlphaNumeric(s1);
  const a2 = normalizeAlphaNumeric(s2);
  if (a1 && a1 === a2) return true;

  const p1 = phoneticNormalize(s1);
  const p2 = phoneticNormalize(s2);
  if (p1 && p1 === p2) return true;

  return calculateStringSimilarity(p1, p2) >= 0.85;
}

export function generateArtistVariants(artistName: string | null | undefined): string[] {
  if (!artistName || !artistName.trim()) return [];
  const variants = new Set<string>();
  const trimmed = artistName.trim();
  const lower = trimmed.toLowerCase();
  variants.add(trimmed);
  variants.add(lower);
  variants.add(lower.replace(/aa+/g, 'a').replace(/ee+|ii+/g, 'i').replace(/oo+|uu+/g, 'u'));

  if (lower.includes('a') && !lower.includes('aa')) {
    const parts = lower.split(/\s+/);
    const last = parts[parts.length - 1];
    const lastA = last.lastIndexOf('a');
    if (lastA >= 0) {
      parts[parts.length - 1] = `${last.slice(0, lastA)}aa${last.slice(lastA + 1)}`;
      variants.add(parts.join(' '));
    }
  }
  return Array.from(variants);
}

export function isDurationMatch(
  trackLengthMs: number | null | undefined,
  catalogDurationSec: number | null | undefined
): boolean {
  if (trackLengthMs == null || catalogDurationSec == null) return false;
  const trackSec = Math.round(trackLengthMs / 1000);
  return Math.abs(trackSec - catalogDurationSec) <= 3;
}

export function isTrackFuzzyMatch(
  trackTitle: string | null | undefined,
  trackLengthMs: number | null | undefined,
  catalogTitle: string | null | undefined,
  catalogDurationSec: number | null | undefined
): boolean {
  if (!trackTitle || !catalogTitle) return false;
  const durationMatches = isDurationMatch(trackLengthMs, catalogDurationSec);
  const p1 = phoneticNormalize(trackTitle);
  const p2 = phoneticNormalize(catalogTitle);

  if (p1 && p1 === p2) return true;
  if (p1 && p2 && (p1.startsWith(p2) || p2.startsWith(p1) || p1.includes(p2) || p2.includes(p1))) {
    return true;
  }

  const w1 = p1.split(/\s+/).filter(Boolean);
  const w2 = p2.split(/\s+/).filter(Boolean);
  let commonWords = 0;
  for (const word1 of w1) {
    if (word1.length < 3) continue;
    for (const word2 of w2) {
      if (
        word1 === word2 ||
        (word1.length >= 4 && word2.length >= 4 && calculateStringSimilarity(word1, word2) >= 0.75)
      ) {
        commonWords++;
        break;
      }
    }
  }

  if (durationMatches) {
    if (commonWords >= 1 || calculateStringSimilarity(p1, p2) >= 0.35) return true;
  }

  const sig1 = w1.filter((w) => w.length >= 3).length;
  return sig1 > 0 && commonWords >= Math.ceil(sig1 * 0.6);
}
