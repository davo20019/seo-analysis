import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

export type LogFormat = "combined" | "json" | "cloudflare" | "fastly" | "unknown";

export interface RawLogEntry {
  ip: string;
  timestamp: string;       // ISO 8601
  method: string;
  url: string;
  status: number;
  userAgent: string;
  /** Referer header when the format carries it (undefined when absent or "-"). */
  referer?: string;
}

// host ident authuser [date] "request" status bytes ["referer" "user-agent"] [extra fields…]
// Quoted fields accept backslash escapes (Apache writes `\"`, nginx writes `\x22`).
// Referer/UA are optional (Common Log Format) and anything after the UA is ignored
// (nginx `"$http_x_forwarded_for"`, `$request_time`, …).
const QUOTED = String.raw`"((?:[^"\\]|\\.)*)"`;
const COMBINED_RE = new RegExp(
  String.raw`^(\S+) \S+ (?:"(?:[^"\\]|\\.)*"|\S+) \[([^\]]+)\] ` +
  QUOTED +
  String.raw` (\d{3}|-) (\S+)(?: ` + QUOTED + " " + QUOTED + String.raw`)?(?:\s.*)?$`
);
const REQUEST_RE = /^(\S+) (.*?)(?: HTTP\/[\d.]+)?$/;

/** Minimum share of sampled lines that must look like one format. */
const DETECT_MIN_MATCHES = 3;

export function detectLogFormat(sampleLines: string[]): LogFormat {
  const nonEmpty = sampleLines.filter((l) => l.trim().length > 0).slice(0, 10);
  if (nonEmpty.length === 0) return "unknown";
  const threshold = Math.min(DETECT_MIN_MATCHES, nonEmpty.length);

  const combinedMatches = nonEmpty.filter((l) => parseCombined(l) !== null).length;
  const jsonObjects = nonEmpty
    .map((l) => parseJsonObject(l))
    .filter((v): v is Record<string, unknown> => v !== null);

  if (combinedMatches >= threshold && combinedMatches >= jsonObjects.length) return "combined";
  if (jsonObjects.length >= threshold) {
    const cf = jsonObjects.filter((o) => "EdgeStartTimestamp" in o || "ClientRequestUserAgent" in o).length;
    const fastly = jsonObjects.filter((o) => "client_ip" in o && "fastly_id" in o).length;
    if (cf * 2 > jsonObjects.length) return "cloudflare";
    if (fastly * 2 > jsonObjects.length) return "fastly";
    return "json";
  }
  return "unknown";
}

export type ParsedLine =
  | { ok: true; entry: RawLogEntry }
  | { ok: false; line: string };

/**
 * Like parseLogStream, but also yields every non-empty line that could not be
 * parsed so callers can count it (totalLines / parseErrors) and keep samples.
 */
export async function* parseLogLines(
  input: Readable,
  format: LogFormat
): AsyncIterable<ParsedLine> {
  if (format === "unknown") {
    throw new Error("Cannot parse stream with format=unknown");
  }
  const rl = createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim().length === 0) continue;
    const entry = parseLine(line, format);
    if (entry === null) yield { ok: false, line };
    else yield { ok: true, entry };
  }
}

export async function* parseLogStream(
  input: Readable,
  format: LogFormat
): AsyncIterable<RawLogEntry> {
  for await (const r of parseLogLines(input, format)) {
    if (r.ok) yield r.entry;
  }
}

export function parseLine(line: string, format: LogFormat): RawLogEntry | null {
  if (format === "combined") return parseCombined(line);
  if (format === "json") return parseGenericJson(line);
  if (format === "cloudflare") return parseCloudflare(line);
  if (format === "fastly") return parseFastly(line);
  return null;
}

function parseJsonObject(line: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(line);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function toStatus(v: unknown): number {
  return typeof v === "number" ? v : Number.parseInt(String(v ?? ""), 10);
}

/**
 * Normalize a log timestamp. Accepts RFC 3339 / ISO strings (returned as-is when
 * Date.parse understands them), `+0000`-style offsets, and epoch numbers or
 * numeric strings in seconds, milliseconds, microseconds or nanoseconds
 * (Cloudflare Logpush defaults to `unixnano`). Returns "" when unusable.
 */
export function normalizeTimestamp(v: unknown): string {
  if (typeof v === "number") return epochToIso(v);
  if (typeof v !== "string") return "";
  const t = v.trim();
  if (t === "") return "";
  if (/^\d+(\.\d+)?$/.test(t)) return epochToIso(Number(t));
  if (!Number.isNaN(Date.parse(t))) return t;
  // "2026-04-25T10:15:23+0000" → "+00:00" (not every engine accepts the compact offset)
  const fixed = t.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (!Number.isNaN(Date.parse(fixed))) return fixed;
  return "";
}

function epochToIso(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  let ms: number;
  if (n >= 1e17) ms = n / 1e6;        // nanoseconds
  else if (n >= 1e14) ms = n / 1e3;   // microseconds
  else if (n >= 1e11) ms = n;         // milliseconds
  else ms = n * 1000;                 // seconds
  const d = new Date(Math.round(ms));
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function parseGenericJson(line: string): RawLogEntry | null {
  const obj = parseJsonObject(line);
  if (obj === null) return null;
  return {
    ip:        str(obj.ip),
    timestamp: normalizeTimestamp(obj.timestamp),
    method:    str(obj.method),
    url:       str(obj.url),
    status:    toStatus(obj.status),
    userAgent: str(obj.userAgent),
    referer:   cleanReferer(str(obj.referer) || str(obj.referrer))
  };
}

function parseCloudflare(line: string): RawLogEntry | null {
  const obj = parseJsonObject(line);
  if (obj === null) return null;
  return {
    ip:        str(obj.ClientIP),
    timestamp: normalizeTimestamp(obj.EdgeStartTimestamp),
    method:    str(obj.ClientRequestMethod),
    url:       str(obj.ClientRequestURI),
    status:    toStatus(obj.EdgeResponseStatus),
    userAgent: str(obj.ClientRequestUserAgent),
    referer:   cleanReferer(str(obj.ClientRequestReferer))
  };
}

function parseFastly(line: string): RawLogEntry | null {
  const obj = parseJsonObject(line);
  if (obj === null) return null;
  return {
    ip:        str(obj.client_ip),
    timestamp: normalizeTimestamp(obj.timestamp),
    method:    str(obj.request_method),
    url:       str(obj.url),
    status:    toStatus(obj.status),
    userAgent: str(obj.user_agent),
    referer:   cleanReferer(str(obj.referer) || str(obj.request_referer) || str(obj.referrer))
  };
}

/** undefined for an empty or "-" referer, so entries without one compare equal to before. */
function cleanReferer(value: string): string | undefined {
  const v = value.trim();
  return v === "" || v === "-" ? undefined : v;
}

function unescapeLogField(s: string): string {
  if (!s.includes("\\")) return s;
  return s.replace(/\\x([0-9a-fA-F]{2})|\\(.)/g, (_m, hex: string | undefined, ch: string | undefined) =>
    hex !== undefined ? String.fromCharCode(Number.parseInt(hex, 16)) : (ch ?? ""));
}

function parseCombined(line: string): RawLogEntry | null {
  const m = line.match(COMBINED_RE);
  if (m === null) return null;
  const [, ip, ts, rawRequest, status, , rawReferer, rawUa] = m;
  const timestamp = clfToIso(ts);
  if (timestamp === null) return null;
  const request = unescapeLogField(rawRequest);
  let method = "-";
  let url = "";
  if (request !== "-" && request !== "") {
    const r = request.match(REQUEST_RE);
    if (r === null) return null;
    method = r[1];
    url = r[2];
  }
  const ua = rawUa === undefined ? "" : unescapeLogField(rawUa);
  return {
    ip,
    timestamp,
    method,
    url,
    status: status === "-" ? 0 : Number.parseInt(status, 10),
    userAgent: ua === "-" ? "" : ua,
    referer: cleanReferer(rawReferer === undefined ? "" : unescapeLogField(rawReferer))
  };
}

const MONTHS: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12"
};

function clfToIso(stamp: string): string | null {
  // "25/Apr/2026:10:15:23 +0000"
  const m = stamp.match(/^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/);
  if (m === null) return null;
  const [, day, monStr, year, hh, mm, ss, tz] = m;
  const mon = MONTHS[monStr];
  if (mon === undefined) return null;
  const offset = `${tz.slice(0, 3)}:${tz.slice(3)}`;
  return `${year}-${mon}-${day}T${hh}:${mm}:${ss}${offset}`;
}
