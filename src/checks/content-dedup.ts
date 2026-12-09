import type {
  ContentCluster,
  ContentClusterMember,
  ContentDedupReport,
  PageReport,
} from "../types.js";

export const SHINGLE_SIZE = 5;
export const MIN_WORDS = 50;
export const SIMILARITY_THRESHOLD = 0.85;
export const NUM_HASHES = 128;
export const LSH_BANDS = 16;
export const LSH_ROWS_PER_BAND = 8;  // LSH_BANDS * LSH_ROWS_PER_BAND === NUM_HASHES

/** Sites with at least this many analyzable pages get site-wide boilerplate removed. */
export const BOILERPLATE_MIN_PAGES = 5;
/** A shingle on more than this share of pages is treated as template (nav/footer). */
export const BOILERPLATE_PAGE_SHARE = 0.5;
/** If boilerplate removal leaves fewer distinct shingles than this, compare the full text. */
export const MIN_DISTINCT_SHINGLES = 20;

// MinHash via universal hashing: h_i(x) = (a_i * x + b_i) mod p, p = 2^31 - 1.
// x is a 32-bit FNV-1a hash of the shingle reduced mod p. a_i * x would exceed
// 2^53, so a_i is split into 16-bit halves; every intermediate stays < 2^49 and
// is therefore exact in IEEE-754 doubles.
const MERSENNE_P = 2147483647; // 2^31 - 1
const TWO_31 = 2147483648;
const INV_2_31 = 1 / TWO_31; // exact power of two

function makeCoefficients(): { a: Float64Array; b: Float64Array } {
  // Fixed-seed xorshift32 so signatures are stable across runs and versions.
  let s = 0x9e3779b9 >>> 0;
  const next = (): number => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
  const a = new Float64Array(NUM_HASHES);
  const b = new Float64Array(NUM_HASHES);
  for (let i = 0; i < NUM_HASHES; i += 1) {
    a[i] = 1 + (next() % (MERSENNE_P - 1)); // [1, p-1]
    b[i] = next() % MERSENNE_P; // [0, p-1]
  }
  return { a, b };
}

const COEFF = makeCoefficients();
const A_HI = Float64Array.from(COEFF.a, (v) => Math.floor(v / 65536));
const A_LO = Float64Array.from(COEFF.a, (v) => v % 65536);

/** Exposed for tests (BigInt reference check); not part of the public API. */
export const MINHASH_INTERNALS = { a: COEFF.a, b: COEFF.b, p: MERSENNE_P } as const;

/** 32-bit FNV-1a over UTF-16 code units. */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function shingle(tokens: string[], k: number): Set<string> {
  if (tokens.length < k) return new Set();
  const out = new Set<string>();
  for (let i = 0; i <= tokens.length - k; i += 1) {
    out.add(tokens.slice(i, i + k).join(" "));
  }
  return out;
}

function shingleHashes(tokens: string[], k: number): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i + k <= tokens.length; i += 1) {
    out.add(fnv1a32(tokens.slice(i, i + k).join(" ")));
  }
  return out;
}

function signatureFromHashes(hashes: Iterable<number>): number[] {
  const sig = new Float64Array(NUM_HASHES).fill(MERSENNE_P);
  const B = COEFF.b;
  for (const h of hashes) {
    const x = h % MERSENNE_P;
    for (let i = 0; i < NUM_HASHES; i += 1) {
      // (a*x + b) mod p with a = aHi*2^16 + aLo. Mersenne reduction
      // (v mod p = (v mod 2^31) + floor(v / 2^31), then one conditional
      // subtract) replaces the slow floating-point %. All values < 2^49: exact.
      let v = A_HI[i] * x; // < 2^46
      let q = Math.floor(v * INV_2_31);
      v = v - q * TWO_31 + q; // < 2^31 + 2^15
      if (v >= MERSENNE_P) v -= MERSENNE_P;
      v = v * 65536 + A_LO[i] * x + B[i]; // < 2^48
      q = Math.floor(v * INV_2_31);
      v = v - q * TWO_31 + q; // < 2^31 + 2^17
      if (v >= MERSENNE_P) v -= MERSENNE_P;
      if (v < sig[i]) sig[i] = v;
    }
  }
  return Array.from(sig);
}

/** 128-value MinHash signature of a shingle set (values in [0, 2^31 - 1)). */
export function minHashSignature(shingles: Set<string>): number[] {
  const hashes: number[] = [];
  for (const s of shingles) hashes.push(fnv1a32(s));
  return signatureFromHashes(hashes);
}

/** Key identifying the URL a page consolidates to (its canonical, else itself). */
function canonicalKey(page: PageReport): string {
  const strip = (u: string): string => {
    try {
      const url = new URL(u);
      url.hash = "";
      return url.toString();
    } catch {
      return u;
    }
  };
  const canonical = page.checks.canonical?.trim();
  if (canonical) {
    try {
      return strip(new URL(canonical, page.finalUrl).toString());
    } catch {
      // fall through to the page's own URL
    }
  }
  return strip(page.finalUrl);
}

function jaccardFromSignatures(a: number[], b: number[]): number {
  let agree = 0;
  for (let i = 0; i < NUM_HASHES; i += 1) {
    if (a[i] === b[i]) agree += 1;
  }
  return agree / NUM_HASHES;
}

interface PageRecord {
  page: PageReport;
  signature: number[];
  wordCount: number;
  canonicalKey: string;
}

export function buildContentDedupReport(pages: PageReport[]): ContentDedupReport {
  // Build per-page records (skipping pages that don't qualify).
  const prepared: Array<{ page: PageReport; hashes: Set<number>; wordCount: number }> = [];
  let pagesSkipped = 0;
  for (const page of pages) {
    if (page.checks.bodyText === null) {
      pagesSkipped += 1;
      continue;
    }
    const tokens = tokenize(page.checks.bodyText);
    if (tokens.length < MIN_WORDS) {
      pagesSkipped += 1;
      continue;
    }
    const hashes = shingleHashes(tokens, SHINGLE_SIZE);
    if (hashes.size === 0) {
      pagesSkipped += 1;
      continue;
    }
    prepared.push({ page, hashes, wordCount: tokens.length });
  }

  // Site-wide boilerplate (nav, footer, cookie banners): shingles present on
  // more than half the pages are template, not content. Pages that are *only*
  // template (too few shingles left) fall back to their full text so genuine
  // whole-page duplicates are still caught.
  let boilerplate: Set<number> | null = null;
  if (prepared.length >= BOILERPLATE_MIN_PAGES) {
    const df = new Map<number, number>();
    for (const p of prepared) for (const h of p.hashes) df.set(h, (df.get(h) ?? 0) + 1);
    const limit = prepared.length * BOILERPLATE_PAGE_SHARE;
    boilerplate = new Set<number>();
    for (const [h, n] of df) if (n > limit) boilerplate.add(h);
  }

  const records: PageRecord[] = prepared.map(({ page, hashes, wordCount }) => {
    let use: Iterable<number> = hashes;
    if (boilerplate && boilerplate.size > 0) {
      const content: number[] = [];
      for (const h of hashes) if (!boilerplate.has(h)) content.push(h);
      if (content.length >= MIN_DISTINCT_SHINGLES) use = content;
    }
    return { page, signature: signatureFromHashes(use), wordCount, canonicalKey: canonicalKey(page) };
  });

  if (records.length < 2) {
    return {
      clusters: [],
      totalNearDuplicatePages: 0,
      pagesAnalyzed: records.length,
      pagesSkipped,
    };
  }

  // LSH bucketing — bands of LSH_ROWS_PER_BAND.
  const buckets = new Map<string, number[]>();
  for (let r = 0; r < records.length; r += 1) {
    const sig = records[r].signature;
    for (let band = 0; band < LSH_BANDS; band += 1) {
      const start = band * LSH_ROWS_PER_BAND;
      const slice = sig.slice(start, start + LSH_ROWS_PER_BAND).join(",");
      const key = `${band}:${slice}`;
      const list = buckets.get(key);
      if (list) list.push(r);
      else buckets.set(key, [r]);
    }
  }

  // Verify candidate pairs with full Jaccard.
  const candidates = new Set<string>();
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    for (let a = 0; a < list.length; a += 1) {
      for (let b = a + 1; b < list.length; b += 1) {
        const i = Math.min(list[a], list[b]);
        const j = Math.max(list[a], list[b]);
        candidates.add(`${i},${j}`);
      }
    }
  }

  const verified: Array<{ i: number; j: number; sim: number }> = [];
  for (const k of candidates) {
    const [iStr, jStr] = k.split(",");
    const i = Number(iStr);
    const j = Number(jStr);
    // One page canonicalizes to the other (or both to the same URL): already consolidated.
    if (records[i].canonicalKey === records[j].canonicalKey) continue;
    const sim = jaccardFromSignatures(records[i].signature, records[j].signature);
    if (sim >= SIMILARITY_THRESHOLD) verified.push({ i, j, sim });
  }

  // Union-find clustering.
  const parent = Array.from({ length: records.length }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (const v of verified) union(v.i, v.j);

  // Group into connected components.
  const componentsByRoot = new Map<number, number[]>();
  for (let i = 0; i < records.length; i += 1) {
    const root = find(i);
    const list = componentsByRoot.get(root);
    if (list) list.push(i);
    else componentsByRoot.set(root, [i]);
  }

  // Build cluster objects (only for components ≥ 2 members).
  const clusters: ContentCluster[] = [];
  for (const indices of componentsByRoot.values()) {
    if (indices.length < 2) continue;

    // Pick representative: longest wordCount, ties by URL lex.
    let repIdx = indices[0];
    for (const i of indices) {
      const a = records[i];
      const b = records[repIdx];
      if (a.wordCount > b.wordCount) repIdx = i;
      else if (a.wordCount === b.wordCount && a.page.finalUrl < b.page.finalUrl) repIdx = i;
    }
    const repSignature = records[repIdx].signature;

    const members: ContentClusterMember[] = indices.map((i) => ({
      url: records[i].page.finalUrl,
      similarityToRepresentative:
        i === repIdx ? 1.0 : jaccardFromSignatures(records[i].signature, repSignature),
    }));

    clusters.push({
      representativeUrl: records[repIdx].page.finalUrl,
      members,
      shingleSize: SHINGLE_SIZE,
      threshold: SIMILARITY_THRESHOLD,
    });
  }

  // Sort by member count desc, ties by representative URL.
  clusters.sort((a, b) => {
    if (b.members.length !== a.members.length) return b.members.length - a.members.length;
    return a.representativeUrl.localeCompare(b.representativeUrl);
  });

  // Push per-member issue.
  const recordByUrl = new Map<string, PageRecord>();
  for (const r of records) recordByUrl.set(r.page.finalUrl, r);
  let totalNearDuplicatePages = 0;
  for (const c of clusters) {
    totalNearDuplicatePages += c.members.length;
    for (const m of c.members) {
      const rec = recordByUrl.get(m.url);
      if (!rec) continue;
      rec.page.issues.push({
        code: "CONTENT_NEAR_DUPLICATE",
        severity: "medium",
        message: `Page is part of a ${c.members.length}-page near-duplicate cluster (representative: ${c.representativeUrl}).`,
        recommendation:
          "Review whether these pages should be consolidated, canonicalized, or differentiated. Common causes: templated content with thin unique text, scraped/syndicated content, parameter variants without canonical tags.",
      });
    }
  }

  return {
    clusters,
    totalNearDuplicatePages,
    pagesAnalyzed: records.length,
    pagesSkipped,
  };
}
