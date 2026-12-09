/**
 * IP helpers: canonical forms (so forward-confirm and range checks don't depend
 * on how an address was spelled) and a CIDR matcher for IPv4 + IPv6.
 */

interface ParsedIp {
  version: 4 | 6;
  value: bigint;
}

function parseIpv4(s: string): bigint | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  let v = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    v = (v << 8n) | BigInt(n);
  }
  return v;
}

function parseIpv6(input: string): bigint | null {
  let s = input;
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  if (!s.includes(":")) return null;

  // Trailing dotted-quad (e.g. ::ffff:1.2.3.4) → two hextets.
  let tailGroups: number[] = [];
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (v4 === null) return null;
    tailGroups = [Number(v4 >> 16n), Number(v4 & 0xffffn)];
    s = s.slice(0, lastColon + 1); // "::ffff:" | "::" | "0:0:0:0:0:ffff:"
    if (!s.endsWith("::")) s = s.slice(0, -1);
  }

  const dbl = s.indexOf("::");
  if (dbl !== -1 && s.indexOf("::", dbl + 1) !== -1) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  let groups: number[];
  const want = 8 - tailGroups.length;
  if (dbl !== -1) {
    const head = parseGroups(s.slice(0, dbl));
    const rest = parseGroups(s.slice(dbl + 2));
    if (head === null || rest === null) return null;
    const fill = want - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array<number>(fill).fill(0), ...rest];
  } else {
    const all = parseGroups(s);
    if (all === null || all.length !== want) return null;
    groups = all;
  }
  groups = [...groups, ...tailGroups];
  if (groups.length !== 8) return null;
  let v = 0n;
  for (const g of groups) v = (v << 16n) | BigInt(g);
  return v;
}

function parseIp(raw: string): ParsedIp | null {
  const s = raw.trim();
  if (s === "") return null;
  const v4 = parseIpv4(s);
  if (v4 !== null) return { version: 4, value: v4 };
  const v6 = parseIpv6(s);
  if (v6 === null) return null;
  // Unwrap IPv4-mapped (::ffff:a.b.c.d) so it compares equal to the IPv4 form.
  if (v6 >> 32n === 0xffffn) {
    return { version: 4, value: v6 & 0xffffffffn };
  }
  return { version: 6, value: v6 };
}

function formatIp(p: ParsedIp): string {
  if (p.version === 4) {
    const v = p.value;
    return [24n, 16n, 8n, 0n].map((sh) => String((v >> sh) & 0xffn)).join(".");
  }
  const groups: number[] = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((p.value >> BigInt(i * 16)) & 0xffffn));
  // RFC 5952: compress the longest run (≥2) of zero groups, leftmost on ties.
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { bestStart = i; bestLen = j - i; }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestStart === -1) return hex.join(":");
  const left = hex.slice(0, bestStart).join(":");
  const right = hex.slice(bestStart + bestLen).join(":");
  return `${left}::${right}`;
}

/** Canonical text form of an IP (IPv4 dotted quad, RFC 5952 IPv6), or null if invalid. */
export function canonicalizeIp(raw: string): string | null {
  const p = parseIp(raw);
  return p === null ? null : formatIp(p);
}

export function ipEquals(a: string, b: string): boolean {
  const ca = canonicalizeIp(a);
  return ca !== null && ca === canonicalizeIp(b);
}

interface Cidr {
  version: 4 | 6;
  network: bigint;
  mask: bigint;
}

function parseCidr(raw: string): Cidr | null {
  const [addr, lenStr, extra] = raw.trim().split("/");
  if (extra !== undefined || addr === undefined) return null;
  const ip = parseIp(addr);
  if (ip === null) return null;
  const bits = ip.version === 4 ? 32 : 128;
  // An IPv4-mapped IPv6 prefix (::ffff:a.b.c.d/120) — convert length to the IPv4 scale.
  const isMapped = ip.version === 4 && addr.includes(":");
  let len = lenStr === undefined ? bits : Number(lenStr);
  if (lenStr !== undefined && !/^\d{1,3}$/.test(lenStr)) return null;
  if (isMapped) len -= 96;
  if (!Number.isInteger(len) || len < 0 || len > bits) return null;
  const all = (1n << BigInt(bits)) - 1n;
  const mask = len === 0 ? 0n : (all << BigInt(bits - len)) & all;
  return { version: ip.version, network: ip.value & mask, mask };
}

export interface CidrMatcher {
  contains(ip: string): boolean;
  readonly size: number;
}

/** Build a matcher over CIDR prefixes (IPv4 and IPv6). Invalid prefixes are ignored. */
export function createCidrMatcher(prefixes: Iterable<string>): CidrMatcher {
  const v4: Cidr[] = [];
  const v6: Cidr[] = [];
  for (const p of prefixes) {
    const c = parseCidr(p);
    if (c === null) continue;
    (c.version === 4 ? v4 : v6).push(c);
  }
  return {
    size: v4.length + v6.length,
    contains(raw) {
      const ip = parseIp(raw);
      if (ip === null) return false;
      const list = ip.version === 4 ? v4 : v6;
      for (const c of list) {
        if ((ip.value & c.mask) === c.network) return true;
      }
      return false;
    },
  };
}
