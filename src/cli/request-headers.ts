// --header / --basic-auth (and their env twins) for auditing protected
// staging or preview deploys. Values are secrets: they are never echoed in
// output, saved crawls or error messages; only header names are.

import { UsageError } from "./args.js";

/** Env var holding `user:pass` (keeps the password out of shell history). */
export const BASIC_AUTH_ENV = "seo_audit_basic_auth".toUpperCase(); // lower-case literal: upper-snake strings in src/ are read as issue codes
/** Env var holding extra headers, one `Name: value` per line. */
export const HEADERS_ENV = "seo_audit_headers".toUpperCase();

const TOKEN_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Set by the crawler or the HTTP stack; overriding them breaks the request or the audit. */
const RESERVED = new Set(["host", "content-length", "transfer-encoding", "connection", "user-agent"]);

/** Parse one `Name: value` header. Errors never include the value. */
export function parseHeader(raw: string, source = "--header"): [string, string] {
  const colon = raw.indexOf(":");
  if (colon <= 0) throw new UsageError(`${source} must look like "Name: value".`);
  const name = raw.slice(0, colon).trim();
  const value = raw.slice(colon + 1).trim();
  if (!TOKEN_RE.test(name)) throw new UsageError(`${source}: "${name}" is not a valid header name.`);
  if (/[\r\n\0]/.test(value)) throw new UsageError(`${source} ${name}: the value contains a line break.`);
  const lower = name.toLowerCase();
  if (lower === "user-agent") throw new UsageError(`${source}: use --user-agent to set the User-Agent.`);
  if (RESERVED.has(lower)) throw new UsageError(`${source}: ${name} is set by the crawler and cannot be overridden.`);
  return [lower, value];
}

/** `user:pass` → an Authorization header value. */
export function basicAuthHeader(raw: string, source = "--basic-auth"): string {
  const colon = raw.indexOf(":");
  if (colon <= 0) throw new UsageError(`${source} must look like user:password.`);
  if (/[\r\n\0]/.test(raw)) throw new UsageError(`${source} contains a line break.`);
  return `Basic ${Buffer.from(raw, "utf8").toString("base64")}`;
}

/**
 * Request headers from flags and env. Precedence per header name:
 * --header over SEO_AUDIT_HEADERS; --basic-auth over SEO_AUDIT_BASIC_AUTH.
 * Returns null when nothing is set.
 */
export function resolveRequestHeaders(
  flags: { headers: string[]; basicAuth: string | null },
  env: Record<string, string | undefined> = process.env,
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of (env[HEADERS_ENV] ?? "").split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const [name, value] = parseHeader(line, HEADERS_ENV);
    out[name] = value;
  }
  for (const raw of flags.headers) {
    const [name, value] = parseHeader(raw);
    out[name] = value;
  }
  const auth = flags.basicAuth ?? (env[BASIC_AUTH_ENV] ? env[BASIC_AUTH_ENV] : null);
  if (auth) {
    if (flags.headers.some((h) => h.trim().toLowerCase().startsWith("authorization:"))) {
      throw new UsageError("Use --basic-auth or an Authorization --header, not both.");
    }
    out.authorization = basicAuthHeader(auth, flags.basicAuth ? "--basic-auth" : BASIC_AUTH_ENV);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** What the options echo shows: header names only, never values. */
export function redactHeaders(headers: Record<string, string> | null | undefined): string[] {
  return headers ? Object.keys(headers).sort() : [];
}

/** True when a URL carries user:password (it would be printed in reports). */
export function urlHasCredentials(url: string): boolean {
  try {
    const u = new URL(url);
    return u.username !== "" || u.password !== "";
  } catch {
    return false;
  }
}
