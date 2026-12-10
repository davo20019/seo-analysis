import { describe, it, expect } from "vitest";
import { Ga4EnrichmentSource, pickBestGa4Property } from "../../src/enrichment/ga4.js";
import { GoogleServiceAccountAuth } from "../../src/enrichment/google-auth.js";
import type { PageReport } from "../../src/types.js";

describe("pickBestGa4Property", () => {
  it("matches a single web data stream by host", () => {
    const result = pickBestGa4Property("https://example.com", [
      {
        property: "properties/123",
        displayName: "Example",
        webStreams: [{ defaultUri: "https://example.com" }],
      },
    ]);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.property).toBe("properties/123");
  });

  it("strips leading www. on either side of the comparison", () => {
    const result = pickBestGa4Property("https://example.com", [
      {
        property: "properties/123",
        displayName: "Example",
        webStreams: [{ defaultUri: "https://www.example.com" }],
      },
    ]);
    expect(result.kind).toBe("ok");
  });

  it("returns ambiguous with the candidate list when multiple properties match", () => {
    const result = pickBestGa4Property("https://example.com", [
      {
        property: "properties/123",
        displayName: "Prod",
        webStreams: [{ defaultUri: "https://example.com" }],
      },
      {
        property: "properties/456",
        displayName: "Staging",
        webStreams: [{ defaultUri: "https://example.com" }],
      },
    ]);
    expect(result.kind).toBe("ambiguous");
    if (result.kind === "ambiguous") {
      expect(result.candidates.map((c) => c.property)).toEqual([
        "properties/123",
        "properties/456",
      ]);
    }
  });

  it("returns none when no web data stream matches the origin", () => {
    const result = pickBestGa4Property("https://example.com", [
      {
        property: "properties/789",
        displayName: "Other",
        webStreams: [{ defaultUri: "https://other.com" }],
      },
    ]);
    expect(result.kind).toBe("none");
  });
});

describe("Ga4EnrichmentSource Admin-API auto-resolve", () => {
  it("auto-resolves a single matching property and skips Admin calls when override given", async () => {
    let adminCalls = 0;
    let dataCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.startsWith("https://analyticsadmin.googleapis.com/")) {
        adminCalls += 1;
        if (url.endsWith("/accountSummaries")) {
          return jsonResponse({
            accountSummaries: [
              {
                account: "accounts/1",
                propertySummaries: [
                  { property: "properties/111", displayName: "Example" },
                ],
              },
            ],
          });
        }
        if (url.endsWith("/properties/111/dataStreams")) {
          return jsonResponse({
            dataStreams: [
              { type: "WEB_DATA_STREAM", webStreamData: { defaultUri: "https://example.com" } },
            ],
          });
        }
      }
      if (url.includes(":runReport")) {
        dataCalls += 1;
        return jsonResponse({
          rows: [
            {
              dimensionValues: [{ value: "https://example.com/foo" }],
              metricValues: [{ value: "10" }, { value: "20" }, { value: "8" }, { value: "0.7" }],
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const source = new Ga4EnrichmentSource({
      days: 30,
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await source.fetch("https://example.com", "https://example.com/");
    // Task 4 only verifies the resolution wiring; row-content assertions are in Task 5.
    expect(adminCalls).toBe(2);
    expect(dataCalls).toBe(1);
    expect(source.lastResult?.property).toBe("properties/111");
  });

  it("with property override, skips Admin calls entirely", async () => {
    let adminCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.startsWith("https://analyticsadmin.googleapis.com/")) {
        adminCalls += 1;
        throw new Error("Admin API should not be called when property is set");
      }
      if (url.includes(":runReport")) {
        return jsonResponse({ rows: [], rowCount: 0 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      days: 7,
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await source.fetch("https://example.com", "https://example.com/");
    expect(adminCalls).toBe(0);
    expect(source.lastResult?.property).toBe("properties/999");
  });

  it("throws with the candidate list when multiple properties match", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.endsWith("/accountSummaries")) {
        return jsonResponse({
          accountSummaries: [
            {
              account: "accounts/1",
              propertySummaries: [
                { property: "properties/111", displayName: "Prod" },
                { property: "properties/222", displayName: "Staging" },
              ],
            },
          ],
        });
      }
      if (url.endsWith("/properties/111/dataStreams") || url.endsWith("/properties/222/dataStreams")) {
        return jsonResponse({
          dataStreams: [
            { type: "WEB_DATA_STREAM", webStreamData: { defaultUri: "https://example.com" } },
          ],
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const source = new Ga4EnrichmentSource({
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await expect(source.fetch("https://example.com", "https://example.com/")).rejects.toThrow(
      /properties\/111.*properties\/222/s,
    );
  });

  it("throws with a grant-URL hint when no property matches", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.endsWith("/accountSummaries")) {
        return jsonResponse({ accountSummaries: [] });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const source = new Ga4EnrichmentSource({
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await expect(source.fetch("https://example.com", "https://example.com/")).rejects.toThrow(
      /--ga4-property/,
    );
  });

  it("returns parsed metrics keyed by canonical URL on the happy path", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        return jsonResponse({
          rows: [
            {
              dimensionValues: [{ value: "https://example.com/foo" }],
              metricValues: [{ value: "10" }, { value: "20" }, { value: "8" }, { value: "0.7" }],
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    const map = await source.fetch("https://example.com", "https://example.com/");
    expect(source.lastResult?.totalRows).toBe(1);
    const entry = map.get("https://example.com/foo");
    expect(entry).toEqual({
      sessions: 10,
      screenPageViews: 20,
      totalUsers: 8,
      engagementRate: 0.7,
    });
  });

  it("paginates the Data API runReport via offset until rowCount is reached", async () => {
    let runReportCalls = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        runReportCalls += 1;
        const body = JSON.parse((init?.body as string) ?? "{}");
        const offset = body.offset ?? 0;
        // Page 1: 100k rows + rowCount: 150000
        // Page 2: 50k rows
        if (offset === 0) {
          return jsonResponse({
            rows: Array.from({ length: 100_000 }, (_, i) => ({
              dimensionValues: [{ value: `https://example.com/p${i}` }],
              metricValues: [{ value: "1" }, { value: "1" }, { value: "1" }, { value: "0.5" }],
            })),
            rowCount: 150_000,
          });
        }
        return jsonResponse({
          rows: Array.from({ length: 50_000 }, (_, i) => ({
            dimensionValues: [{ value: `https://example.com/q${i}` }],
            metricValues: [{ value: "1" }, { value: "1" }, { value: "1" }, { value: "0.5" }],
          })),
          rowCount: 150_000,
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    const map = await source.fetch("https://example.com", "https://example.com/");
    expect(runReportCalls).toBe(2);
    expect(source.lastResult?.totalRows).toBe(150_000);
    expect(map.size).toBeGreaterThanOrEqual(150_000);
  });

  it("maps 403 to a Property-Access-Management hint", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        return new Response("Forbidden", { status: 403 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await expect(source.fetch("https://example.com", "https://example.com/")).rejects.toThrow(
      /Property Access Management/i,
    );
  });

  it("maps 404 to a property-not-found hint", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        return new Response("Not found", { status: 404 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const source = new Ga4EnrichmentSource({
      property: "properties/9999999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await expect(source.fetch("https://example.com", "https://example.com/")).rejects.toThrow(
      /not found|--ga4-property/i,
    );
  });

  it("retries once on 429 with a short backoff, then surfaces the error", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        calls += 1;
        return new Response("Too many", { status: 429 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
      delayMs: () => Promise.resolve(),  // skip the 2s real-time wait
    });
    await expect(source.fetch("https://example.com", "https://example.com/")).rejects.toThrow(
      /429/,
    );
    expect(calls).toBe(2); // initial + one retry
  });

  it("maps 401 to a service-account-key validity hint", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        return new Response("Unauthorized", { status: 401 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    await expect(source.fetch("https://example.com", "https://example.com/")).rejects.toThrow(
      /service-account key|OAuth2/i,
    );
  });

  it("canonicalizes URLs the same way GSC does (utm-stripping, case)", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
      }
      if (url.includes(":runReport")) {
        return jsonResponse({
          rows: [
            {
              dimensionValues: [{ value: "https://Example.com/page/?utm_source=x" }],
              metricValues: [{ value: "5" }, { value: "12" }, { value: "4" }, { value: "0.6" }],
            },
          ],
          rowCount: 1,
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
    });
    const map = await source.fetch("https://example.com", "https://example.com/");
    // canonicalizeForMatch lowercases host, strips utm_*, keeps trailing slash
    expect(map.has("https://example.com/page/")).toBe(true);
  });
});

describe("Ga4EnrichmentSource aiReferrals", () => {
  const tokenOr = (handler: (body: Record<string, unknown>) => Response): typeof fetch => async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("https://oauth2.googleapis.com/token")) return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
    if (url.includes(":runReport")) return handler(JSON.parse((init?.body as string) ?? "{}"));
    throw new Error(`unexpected fetch: ${url}`);
  };
  const mainRows = {
    rows: [
      { dimensionValues: [{ value: "https://example.com/guide" }], metricValues: [{ value: "50" }, { value: "60" }, { value: "40" }, { value: "0.5" }] },
      { dimensionValues: [{ value: "https://example.com/" }], metricValues: [{ value: "10" }, { value: "12" }, { value: "9" }, { value: "0.4" }] },
    ],
    rowCount: 2,
  };

  it("runs one extra query filtered to AI session sources and attaches sessions per page", async () => {
    let aiBody: Record<string, unknown> | null = null;
    const mockFetch = tokenOr((body) => {
      if ((body.dimensions as unknown[]).length === 2) {
        aiBody = body;
        return jsonResponse({
          rows: [
            { dimensionValues: [{ value: "https://example.com/guide" }, { value: "chatgpt.com" }], metricValues: [{ value: "7" }] },
            { dimensionValues: [{ value: "https://example.com/guide" }, { value: "perplexity" }], metricValues: [{ value: "2" }] },
            { dimensionValues: [{ value: "https://example.com/" }, { value: "google" }], metricValues: [{ value: "99" }] },
          ],
        });
      }
      return jsonResponse(mainRows);
    });
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
      aiReferrals: true,
    });
    const map = await source.fetch("https://example.com", "https://example.com/");
    expect(JSON.stringify(aiBody)).toContain("sessionSource");
    expect(JSON.stringify(aiBody)).toContain("FULL_REGEXP");
    expect(map.get("https://example.com/guide")).toMatchObject({ sessions: 50, aiSessions: 9, aiSources: { chatgpt: 7, perplexity: 2 } });
    expect(map.get("https://example.com/")?.aiSessions).toBeUndefined();
    expect(source.lastResult?.aiReferrals).toEqual({
      sessions: 9,
      bySource: { chatgpt: 7, perplexity: 2 },
      topPages: [{ url: "https://example.com/guide", sessions: 9 }],
      error: null,
    });
  });

  it("keeps the main data when the AI query fails", async () => {
    const mockFetch = tokenOr((body) =>
      (body.dimensions as unknown[]).length === 2 ? new Response("bad filter", { status: 400 }) : jsonResponse(mainRows));
    const source = new Ga4EnrichmentSource({
      property: "properties/999",
      auth: new GoogleServiceAccountAuth({ json: testServiceAccountJson() }, mockFetch),
      fetcher: mockFetch,
      aiReferrals: true,
    });
    const map = await source.fetch("https://example.com", "https://example.com/");
    expect(map.get("https://example.com/guide")?.sessions).toBe(50);
    expect(source.lastResult?.aiReferrals?.error).toMatch(/400/);
  });
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function makePage(url: string): PageReport {
  return {
    url,
    finalUrl: url,
    status: 200,
    contentType: "text/html",
    redirectChain: [],
    checks: {
      title: null, titleLength: 0, metaDescription: null, metaDescriptionLength: 0,
      canonical: null, htmlLang: null, expectedLocale: null, hreflang: [],
      robotsMeta: null, h1s: [], wordCount: 0, imagesTotal: 0, imagesMissingAlt: 0,
      internalLinks: 0, incomingInternalLinks: 0,
      internalLinksWithoutAnchorText: 0, internalLinksWithNonDescriptiveAnchorText: 0,
      externalLinks: 0, inSitemap: false,
      openGraph: { title: null, description: null, image: null },
      schemaTypes: [], bodyText: null,
    },
    issues: [],
    discoveredLinks: [],
  };
}

// Same RSA-SHA256 fixture used by gsc.test.ts. The JWT signing path needs
// a real key. NOT a credential — has no permissions anywhere.
function testServiceAccountJson(): string {
  return JSON.stringify({
    type: "service_account",
    client_email: "test@example.iam.gserviceaccount.com",
    private_key: TEST_PRIVATE_KEY,
    token_uri: "https://oauth2.googleapis.com/token",
  });
}

const TEST_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDB9xZK3VbFfNDb
58gFlAqe93ExdEMEbsPgJoJ3WsJ/2IvLjHt6tYbEWokrAAvZvN5zDgZyNyBGvOnv
ub09b73R+gXmxVoTJIpITxqAtelIozcVbwuT2DxV4wTRyWKgJQO9Al8kw+N8uQ7e
4MZA7ZNYMMudaDF/2Yy0QcYSpSAEbN/JxZZDzIWKSqxR2VLFG9cF+WZdmXGEOLpk
ScmDg7TT4T/lyJCmWf+l4PhlMVNzPxxFbS/J8cdIyQHvWcwfPC1Pmg0NE9Tjcwd6
Oo8zXyuKvc8ot+RSCZW2sRJGRUMWpWfZuZQ34IurTkkX6ehGbJEZlVNB5T9JDQEM
2SrtQ2L3AgMBAAECggEABugHdUdUwgcTeTRnxXM7tNhelvAyXWBmK04A6XmnHxqi
gCyWKr6cZpdLcz9mwdDFCH56b9kYG8xyqvHC2T2BOC5oc2LcZsrNg+DHi4f5QApr
KgN5KlLyaY8d36e1k8sYcsaAyBaJv2jCHobDs+P0Nos6w7yC/tYgbdAfzz3ITMpd
9M22wO4aS/G81lI8Sp+IZIeisMhwZHgQjzhIH/+ouY7fvthm3F4Iwjg11/QJ3iwn
m0mXd8+xMFUkMFJV5dTKnhLBPNXGyOhDKULrCk0pJ1A50NAbwuzhX/FZIXvpKfTs
XOtoy8HHF+dHTVQVCbrcYABGHW6ftORXG8fb4FVAqQKBgQDyPF/4aJTimUWLxsgF
3fNqnfMRaedu+1tIbV2p5ENeeXlRQS3FoSZF6BR1u9p+4hNsVa78czrsTd8rrljL
hHRtA+DVrJ1Ba8b13eaIdvIz3ML4KYHHUwxnWvc5R4aHhGFBjPoqxVHfytfQI9ku
+zWxWHbWvXPN0TzfgPuJSIBxdQKBgQDM5qf+8NA1wbCgmNUL/8eEU9nM5jjSsv4t
N6dlnLzRovwaRmubT45oKVsXnQ7lnyKLxKaXWP0J91+8kXa10KnEsMGoQWzrFb3z
mxSvoMqJArWP6S3tUdt0M03y6qV04EX6YA/AS+YIrfMdwy65eCeAY1qSoLSfIIcY
PrU+SiZWuwKBgGo3DFEM+tCmSBqXsAfwIB+eHWfeaSxzIi3ApdvTgAQ7cmehv3Wj
sTwrrvF0WTyN7hMyJ6tDH9Z23VLwzZl6Kp4IySPzCfyIbttlgqXDzbZ47Op7CQDn
XlFJZqFkIqMInfPPQt9SkEbnA5YyAayKzLlRuKHbm2tdN3UBthXTrqUlAoGAGEUv
gzfufFvtuPe8JuTbCtkkLcvm+zyl83WlyCGgfM8btmwEpz5J7GD9EPm07e6rCM8H
jRD8aLGRYW0JkY1B/dNgodNsjoGEnujfWqnB/wEPjKrFZh+ovDh5TPZSwQUxQmtY
GIo4qkjJzc2mt1xR6LYKZ4DbKWE6kgRkoWIzUH8CgYEAlqMXBxjKkmcqe4o6ZBIy
6lUeQvE1KE+4F9zb/k81pcFb3kgfbA7LHFiX42kdlW+5PDSU6bWRrE9otOjP63MS
1SUTV0PMDXIoaF0XF8s2r7VtQc/lIA5QlW7uxa2dt+FIyP30jRVybSI2+mmGsnNF
2OoZ8VrwR2hb2k8YCbMmGtA=
-----END PRIVATE KEY-----`;
