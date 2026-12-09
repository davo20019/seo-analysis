/** URL helpers shared by the assessment and the renderers. */

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** Path segments without empty parts ("/blog/a/" → ["blog", "a"]). */
export function segments(url: string): string[] {
  try {
    return new URL(url).pathname.split("/").filter((s) => s.length > 0);
  } catch {
    return [];
  }
}

/**
 * The longest common directory prefix of the URLs, as a pattern:
 * ["/blog/a", "/blog/b"] → "/blog/*"; ["/docs/x/1", "/docs/x/2"] → "/docs/x/*".
 * Null when the URLs share no first directory.
 */
export function commonPattern(urls: string[]): string | null {
  if (urls.length === 0) return null;
  const segs = urls.map((u) => segments(u));
  const first = segs[0];
  const maxDepth = Math.min(...segs.map((s) => s.length - 1));
  let n = 0;
  while (n < maxDepth && segs.every((s) => s[n] === first[n])) n += 1;
  if (n === 0) return null;
  return `/${first.slice(0, n).join("/")}/*`;
}

/** True when `url`'s path falls under a "/a/b/*" pattern. */
export function underPattern(url: string, pattern: string): boolean {
  const prefix = pattern.slice(0, -1);
  try {
    const p = new URL(url).pathname;
    return p.startsWith(prefix) && p.length > prefix.length;
  } catch {
    return false;
  }
}
