// Estimated pixel width of a title as Google renders desktop title links
// (Arial, 20px). Google truncates by pixel width, not character count, so a
// character limit is only a proxy. This is an estimate: real rendering uses
// kerning and font fallback we don't model.

/** Desktop title link width beyond which Google usually truncates. */
export const TITLE_MAX_WIDTH_PX = 600;

const FONT_SIZE_PX = 20;

/**
 * Arial advance widths in thousandths of an em (Arial is metric-compatible with
 * Helvetica; these are its AFM widths, i.e. the 2048-unit glyph advances / 2.048).
 */
const ARIAL_WIDTHS: Record<string, number> = {
  " ": 278, "!": 278, "\"": 355, "#": 556, "$": 556, "%": 889, "&": 667, "'": 191,
  "(": 333, ")": 333, "*": 389, "+": 584, ",": 278, "-": 333, ".": 278, "/": 278,
  "0": 556, "1": 556, "2": 556, "3": 556, "4": 556, "5": 556, "6": 556, "7": 556, "8": 556, "9": 556,
  ":": 278, ";": 278, "<": 584, "=": 584, ">": 584, "?": 556, "@": 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667,
  L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667,
  W: 944, X: 667, Y: 667, Z: 611,
  "[": 278, "\\": 278, "]": 278, "^": 469, "_": 556, "`": 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500,
  l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500,
  w: 722, x: 500, y: 500, z: 500,
  "{": 334, "|": 260, "}": 334, "~": 584,
  " ": 278, // no-break space
  "–": 556, // en dash
  "—": 1000, // em dash
  "‘": 222, "’": 222, "“": 333, "”": 333,
  "•": 350, // bullet
  "·": 278, // middle dot
  "…": 1000, // ellipsis
  "»": 556, "«": 556,
  "©": 737, "®": 737, "™": 1000,
  "€": 556, "£": 556,
  "ß": 611, "æ": 889, "Æ": 1000, "ø": 611, "Ø": 778,
};

const DEFAULT_EM = 550;
const FULL_WIDTH_EM = 1000;

/** CJK ideographs, kana, Hangul, fullwidth forms and emoji render about 1em wide. */
function isFullWidth(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe30 && cp <= 0xfe4f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x1f300 && cp <= 0x1faff)
    || (cp >= 0x20000 && cp <= 0x3fffd);
}

const COMBINING = /[̀-ͯ]/g;

function charWidthEm(ch: string): number {
  const known = ARIAL_WIDTHS[ch];
  if (known !== undefined) return known;
  const cp = ch.codePointAt(0)!;
  if (isFullWidth(cp)) return FULL_WIDTH_EM;
  // Zero-width characters and combining marks.
  if ((cp >= 0x0300 && cp <= 0x036f) || cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0;
  // Accented Latin letters: use the base letter's width (é → e).
  const base = ch.normalize("NFD").replace(COMBINING, "");
  if (base && base !== ch && ARIAL_WIDTHS[base] !== undefined) return ARIAL_WIDTHS[base];
  return DEFAULT_EM;
}

/** Estimated rendered width in px of `title` in Arial 20px. */
export function estimateTitleWidthPx(title: string): number {
  let em = 0;
  for (const ch of title) em += charWidthEm(ch);
  return (em / 1000) * FONT_SIZE_PX;
}
