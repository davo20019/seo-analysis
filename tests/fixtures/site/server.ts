/**
 * Ground-truth fixture site for seo-audit ("Lumen & Oak", a small WordPress +
 * WooCommerce lighting shop with a blog, assembly docs and a Spanish section).
 *
 * Pages are static files under pages/ (one index.html per URL, like a static
 * export of the CMS) with two server-side conventions:
 *   - `{{origin}}` is replaced with the site origin (canonicals, hreflang,
 *     sitemaps need absolute URLs and the port is not fixed);
 *   - `<!--#include file="header" -->` inlines partials/header.html.
 * Everything that a static file can't express (redirects, status codes,
 * response headers, the generated 2 MB page, markdown negotiation, the
 * catch-all soft 404) lives in the route tables below.
 *
 * The site is served over HTTPS with a self-signed test certificate
 * (certs/cert.pem, valid for 127.0.0.1 and localhost). Crawl it with
 * NODE_EXTRA_CA_CERTS pointing at that file. The ground truth is expected.json.
 *
 * Standalone: npx tsx tests/fixtures/site/server.ts [--port 4789] [--host 127.0.0.1]
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PAGES = join(ROOT, "pages");
const PUBLIC = join(ROOT, "public");
const PARTIALS = join(ROOT, "partials");
export const FIXTURE_CERT_PATH = join(ROOT, "certs", "cert.pem");
const KEY_PATH = join(ROOT, "certs", "key.pem");

type Headers = Record<string, string>;

interface PageRoute {
  /** Extra response headers (e.g. X-Robots-Tag). */
  headers?: Headers;
  /** Serve without gzip (default: gzip when the client accepts it). */
  noCompression?: boolean;
  /** Gzip but forget `Vary: Accept-Encoding`. */
  noVary?: boolean;
}

/** Per-page response quirks, keyed by path. */
const PAGE_ROUTES: Record<string, PageRoute> = {
  // A staging header that leaked to production.
  "/blog/winter-sale-recap/": { headers: { "X-Robots-Tag": "noindex" } },
  // An SEO plugin rule meant for one bot type, applied to Google.
  "/blog/candle-safety/": { headers: { "X-Robots-Tag": "googlebot: noindex" } },
  // Legacy gallery plugin: its own handler, no compression, "no AI" header.
  "/lookbook/": { noCompression: true, headers: { "X-Robots-Tag": "noai, noimageai" } },
  // CDN rule emits a canonical Link header that disagrees with the HTML.
  "/products/brass-table-lamp-black/": {
    headers: { Link: '<{{origin}}/products/brass-table-lamp/>; rel="canonical"' },
  },
};

interface RedirectRoute {
  status: 301 | 302 | 308;
  location: string;
}

/** Redirects (besides the automatic no-slash -> slash 301 for every page). */
const REDIRECTS: Record<string, RedirectRoute> = {
  // Old WordPress date permalink, then the slash redirect: a 2-hop chain.
  "/2023/05/dimmer-switches/": { status: 301, location: "/blog/dimmer-switches" },
  // A retired guide URL that now points at a blog post.
  "/lighting-guide/": { status: 301, location: "/blog/choosing-warm-white-bulbs/" },
  // Affiliate-style redirect to the shop's marketplace storefront (another host).
  "/go/marketplace/": { status: 302, location: "https://localhost:{{port}}/marketplace/lumen-oak/" },
};

/** Removed URLs that return a real error instead of the catch-all. */
const GONE: Record<string, number> = {
  "/products/discontinued-desk-lamp/": 410,
  "/docs/assembly/desk-lamp.pdf": 410,
  "/es/productos/lampara-roble/": 404,
};

const ASSET_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
};

// 1x1 images: enough for a browser or agent that follows <img src>.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TINY_WEBP = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const TINY_JPG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  "base64",
);

function assetBody(ext: string): Buffer | string {
  if (ext === ".webp") return TINY_WEBP;
  if (ext === ".png") return TINY_PNG;
  if (ext === ".jpg" || ext === ".jpeg") return TINY_JPG;
  if (ext === ".svg") return '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><title>placeholder</title></svg>';
  if (ext === ".css") return "body{font-family:Georgia,serif;margin:0}main{max-width:44rem;margin:0 auto;padding:1rem}\n";
  return "/* fixture script */\n";
}

/** UTC date `daysAgo` days before now, as YYYY-MM-DD (keeps lastmod fresh forever). */
function recentDate(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function render(text: string, origin: string, port: number): string {
  return text
    .replace(/<!--#include file="([a-z0-9-]+)" -->/g, (_m, name: string) =>
      readFileSync(join(PARTIALS, `${name}.html`), "utf8").trimEnd(),
    )
    .replace(/\{\{origin\}\}/g, origin)
    .replace(/\{\{port\}\}/g, String(port))
    .replace(/\{\{recent:(\d+)\}\}/g, (_m, days: string) => recentDate(Number(days)));
}

/** pages/<path>/index.html for a slash-terminated path, or null. */
function pageFile(path: string): string | null {
  if (!path.endsWith("/")) return null;
  const file = normalize(join(PAGES, path, "index.html"));
  if (!file.startsWith(PAGES)) return null;
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

/**
 * The lookbook page: a gallery plugin inlines its whole image index as JSON,
 * which pushes the HTML past the 2 MB Googlebot reads. Generated
 * deterministically so the file isn't committed.
 */
function lookbookGalleryJson(): string {
  const rooms = ["living-room", "bedroom", "reading-nook", "dining", "studio", "hallway"];
  const items: string[] = [];
  for (let i = 0; i < 14_500; i += 1) {
    const room = rooms[i % rooms.length];
    items.push(
      JSON.stringify({
        id: 100_000 + i,
        src: `/wp-content/uploads/lookbook/${room}-${String(i).padStart(5, "0")}.webp`,
        w: 1600,
        h: 1067,
        room,
        caption: `Lookbook frame ${i + 1}, ${room.replace("-", " ")}`,
      }),
    );
  }
  return `{"gallery":"lookbook-2026","items":[${items.join(",")}]}`;
}

let lookbookCache: string | null = null;

const HOME_MARKDOWN = `# Lumen & Oak

Handmade floor lamps, pendants and sconces in oak, linen and brass.

- [Shop lighting](/products/)
- [Journal](/blog/)
- [Assembly guides](/docs/)
`;

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: Headers,
  body: string | Buffer,
  opts: { compress?: boolean; vary?: boolean } = {},
): void {
  const accept = String(req.headers["accept-encoding"] ?? "");
  let payload = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const out: Headers = { ...headers };
  if (opts.compress !== false && /\bgzip\b/.test(accept)) {
    payload = gzipSync(payload, { level: 6 });
    out["Content-Encoding"] = "gzip";
    if (opts.vary !== false) out.Vary = "Accept-Encoding";
  }
  out["Content-Length"] = String(payload.length);
  res.writeHead(status, out);
  res.end(req.method === "HEAD" ? undefined : payload);
}

/** Headers every HTML page gets (WordPress behind nginx; no HSTS anywhere). */
function htmlHeaders(origin: string): Headers {
  return {
    "Content-Type": "text/html; charset=UTF-8",
    "Cache-Control": "public, max-age=300",
    Link: `<${origin}/wp-json/>; rel="https://api.w.org/"`,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
}

function handle(req: IncomingMessage, res: ServerResponse, origin: string, port: number): void {
  const url = new URL(req.url ?? "/", origin);
  const path = url.pathname;
  const host = String(req.headers.host ?? "");

  // A literal "&amp;" in a query means a sitemap parser forgot to decode XML
  // entities. WordPress would ignore the junk parameter; we fail loudly instead.
  if ([...url.searchParams.keys()].some((k) => k.startsWith("amp;"))) {
    send(req, res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "unknown query parameter\n");
    return;
  }

  // The off-site marketplace storefront (only on the "other" host).
  if (host.startsWith("localhost") && path === "/marketplace/lumen-oak/") {
    send(req, res, 200, { "Content-Type": "text/html; charset=UTF-8" },
      "<!doctype html><html lang=\"en\"><head><title>Lumen &amp; Oak on Marketplace</title></head><body><h1>Lumen &amp; Oak storefront</h1></body></html>");
    return;
  }

  if (path === "/robots.txt" || path === "/llms.txt") {
    send(req, res, 200, { "Content-Type": "text/plain; charset=utf-8" },
      render(readFileSync(join(PUBLIC, path.slice(1)), "utf8"), origin, port));
    return;
  }
  if (path === "/sitemap_index.xml") {
    send(req, res, 200, { "Content-Type": "application/xml; charset=UTF-8" },
      render(readFileSync(join(PUBLIC, "sitemap_index.xml"), "utf8"), origin, port));
    return;
  }
  if (path === "/sitemap.php" && url.searchParams.get("type") === "pages" && url.searchParams.get("lang") === "all") {
    send(req, res, 200, { "Content-Type": "application/xml; charset=UTF-8" },
      render(readFileSync(join(PUBLIC, "sitemap-pages.xml"), "utf8"), origin, port));
    return;
  }
  if (path === "/sitemap-posts.xml.gz") {
    const xml = render(readFileSync(join(PUBLIC, "sitemap-posts.xml"), "utf8"), origin, port);
    send(req, res, 200, { "Content-Type": "application/x-gzip" }, gzipSync(Buffer.from(xml, "utf8"), { level: 6 }), {
      compress: false,
    });
    return;
  }

  const ext = /\.[a-z0-9]+$/i.exec(path)?.[0]?.toLowerCase();
  if (ext && ASSET_TYPES[ext] && (path.startsWith("/wp-content/") || path.startsWith("/wp-includes/"))) {
    send(req, res, 200, { "Content-Type": ASSET_TYPES[ext], "Cache-Control": "public, max-age=31536000" }, assetBody(ext));
    return;
  }

  const gone = GONE[path];
  if (gone) {
    send(req, res, gone, htmlHeaders(origin),
      render(readFileSync(join(PUBLIC, "error.html"), "utf8"), origin, port).replace("{{status}}", String(gone)));
    return;
  }

  const redirect = REDIRECTS[path];
  if (redirect) {
    res.writeHead(redirect.status, {
      Location: render(redirect.location, origin, port),
      "Content-Type": "text/html; charset=UTF-8",
      "Content-Length": "0",
    });
    res.end();
    return;
  }

  // Markdown for agents on the homepage, but without `Vary: Accept`.
  if (path === "/" && /text\/markdown/i.test(String(req.headers.accept ?? ""))) {
    send(req, res, 200, { "Content-Type": "text/markdown; charset=utf-8" }, HOME_MARKDOWN, { vary: false });
    return;
  }

  const file = pageFile(path);
  if (file) {
    const route = PAGE_ROUTES[path] ?? {};
    let html = render(readFileSync(file, "utf8"), origin, port);
    if (path === "/lookbook/") {
      lookbookCache ??= lookbookGalleryJson();
      html = html.replace("{{lookbook-json}}", lookbookCache);
    }
    const headers: Headers = { ...htmlHeaders(origin) };
    for (const [k, v] of Object.entries(route.headers ?? {})) headers[k] = render(v, origin, port);
    send(req, res, 200, headers, html, { compress: !route.noCompression, vary: !route.noVary });
    return;
  }

  // WordPress-style trailing slash: /about -> /about/.
  if (!path.endsWith("/") && pageFile(`${path}/`)) {
    res.writeHead(301, { Location: `${path}/${url.search}`, "Content-Length": "0" });
    res.end();
    return;
  }

  // Catch-all: the theme's "not found" template, served with 200 (soft 404).
  send(req, res, 200, htmlHeaders(origin), render(readFileSync(join(PUBLIC, "not-found.html"), "utf8"), origin, port));
}

export interface FixtureSite {
  origin: string;
  port: number;
  close: () => Promise<void>;
}

export async function startFixtureSite(opts: { port?: number; host?: string } = {}): Promise<FixtureSite> {
  const host = opts.host ?? "127.0.0.1";
  let origin = "";
  let port = 0;
  const server: Server = createServer(
    { key: readFileSync(KEY_PATH), cert: readFileSync(FIXTURE_CERT_PATH) },
    (req, res) => {
      try {
        handle(req, res, origin, port);
      } catch (error) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(String(error));
      }
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  port = (server.address() as AddressInfo).port;
  origin = `https://${host.includes(":") ? `[${host}]` : host}:${port}`;
  return {
    origin,
    port,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const port = Number(argValue(args, "--port") ?? 4789);
  const host = argValue(args, "--host") ?? "127.0.0.1";
  const site = await startFixtureSite({ port, host });
  process.stdout.write(`${site.origin}/\n`);
  process.stderr.write(
    `Fixture site listening on ${site.origin}/ (self-signed TLS).\n` +
      `Audit it with:\n  NODE_EXTRA_CA_CERTS=${FIXTURE_CERT_PATH} npx seo-audit ${site.origin}/ --full-sitemap --format agent\n` +
      `Ground truth: ${join(ROOT, "expected.json")}\n`,
  );
  const stop = () => void site.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
