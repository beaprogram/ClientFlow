/**
 * Comparison rules used by the review checks. They tolerate formatting
 * differences (case, spacing, punctuation, accents, common abbreviations,
 * name order) and report anything uncertain as "ambiguous" so a person decides.
 * These checks prioritize review; they do not establish document authenticity.
 */

export type MatchResult = 'match' | 'ambiguous' | 'mismatch';

/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const tokens = (s: string) => normalizeText(s).split(' ').filter(Boolean);

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

const similarity = (a: string, b: string) => 1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join(' ') === [...b].sort().join(' ');
const isSubset = (small: string[], big: string[]) => small.length > 0 && small.every((t) => big.includes(t));

/**
 * Names: the same words in any order match ("CHEN, MAYA" = "Maya Chen").
 * A missing middle name or initial, or a likely typo, is ambiguous.
 */
export function compareNames(submitted: string, extracted: string): MatchResult {
  const a = tokens(submitted);
  const b = tokens(extracted);
  if (!a.length || !b.length) return 'mismatch';
  if (sameSet(a, b)) return 'match';

  // Middle names / initials: every word of the shorter name appears (or is an initial) in the longer.
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const covered = short.every((t) => long.some((u) => u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u))));
  if (covered && short.length >= 2) return 'ambiguous';

  if (similarity([...a].sort().join(' '), [...b].sort().join(' ')) >= 0.85) return 'ambiguous';
  return 'mismatch';
}

const ADDRESS_ABBREVIATIONS: Record<string, string> = {
  st: 'street', str: 'street', ave: 'avenue', av: 'avenue', blvd: 'boulevard', rd: 'road', dr: 'drive',
  ln: 'lane', ct: 'court', pl: 'place', ter: 'terrace', terr: 'terrace', hwy: 'highway', pkwy: 'parkway',
  cir: 'circle', sq: 'square', apt: 'apartment', ste: 'suite', unit: 'apartment', fl: 'floor',
  n: 'north', s: 'south', e: 'east', w: 'west', ne: 'northeast', nw: 'northwest', se: 'southeast', sw: 'southwest',
};

const US_STATES: Record<string, string> = {
  alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca', colorado: 'co', connecticut: 'ct',
  delaware: 'de', florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id', illinois: 'il', indiana: 'in', iowa: 'ia',
  kansas: 'ks', kentucky: 'ky', louisiana: 'la', maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi',
  minnesota: 'mn', mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv',
  'new hampshire': 'nh', 'new jersey': 'nj', 'new mexico': 'nm', 'new york': 'ny', 'north carolina': 'nc',
  'north dakota': 'nd', ohio: 'oh', oklahoma: 'ok', oregon: 'or', pennsylvania: 'pa', 'rhode island': 'ri',
  'south carolina': 'sc', 'south dakota': 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt',
  virginia: 'va', washington: 'wa', 'west virginia': 'wv', wisconsin: 'wi', wyoming: 'wy',
};

const COUNTRY_SUFFIXES = ['united states of america', 'united states', 'usa', 'us', 'america'];

/** Canonical address tokens: expands abbreviations, abbreviates US states, drops the country. */
export function addressTokens(address: string): string[] {
  let s = normalizeText(address);
  for (const c of COUNTRY_SUFFIXES) {
    if (s.endsWith(` ${c}`)) {
      s = s.slice(0, -c.length - 1);
      break;
    }
  }
  for (const [name, abbr] of Object.entries(US_STATES)) s = s.replace(new RegExp(`\\b${name}\\b`, 'g'), abbr);
  // "#4B" / "apt 4b" style unit markers become "apartment 4b"
  return s
    .split(' ')
    .filter(Boolean)
    .map((t) => ADDRESS_ABBREVIATIONS[t] ?? t);
}

/**
 * Addresses: identical after canonicalization match. If one contains all the
 * other's words (e.g. an extra unit number), or they share the house number and
 * postal code with mostly the same words, the difference is ambiguous.
 */
export function compareAddresses(submitted: string, extracted: string): MatchResult {
  const a = addressTokens(submitted);
  const b = addressTokens(extracted);
  if (!a.length || !b.length) return 'mismatch';
  if (a.join(' ') === b.join(' ') || sameSet(a, b)) return 'match';
  if (isSubset(a, b) || isSubset(b, a)) return 'ambiguous';

  const postal = (t: string[]) => t.find((x) => /^\d{5}$|^[a-z]\d[a-z]$|^\d{4}$/.test(x));
  const sameHouse = a[0] === b[0] && /\d/.test(a[0] ?? '');
  const samePostal = postal(a) !== undefined && postal(a) === postal(b);
  const setA = new Set(a);
  const shared = b.filter((t) => setA.has(t)).length;
  const jaccard = shared / new Set([...a, ...b]).size;
  if (sameHouse && samePostal && jaccard >= 0.5) return 'ambiguous';
  if (similarity(a.join(' '), b.join(' ')) >= 0.9) return 'ambiguous';
  return 'mismatch';
}

/** Parses an extracted date. Accepts ISO (YYYY-MM-DD) only; extractors are asked to normalize. */
export function parseIsoDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? d : null;
}

export function daysBetween(earlier: Date, later: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / 86_400_000);
}
