import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { analyzeSite } from "../../src/analyzer.js";
import { compareSnapshots, snapshot } from "../../src/crawl/device-parity.js";
import { robotsEvaluationAgent } from "../../src/crawl/util.js";
import { checkUrlAgainstRobots } from "../../src/checks/robots-checks.js";
import { FAST } from "../helpers/site-server.js";

const page = (body: string, head = "<title>T</title>") => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

describe("compareSnapshots", () => {
  const desktopHtml = page(
    `<h1>Oak lamp</h1><p>${words(400)}</p>${Array.from({ length: 30 }, (_, i) => `<a href="/p${i}">p</a>`).join("")}` +
      `<script type="application/ld+json">{"@type":"Product","name":"Oak lamp","offers":{"@type":"Offer"}}</script>`,
    `<title>Oak lamp</title><meta name="description" content="A lamp"><link rel="canonical" href="https://example.com/oak">`,
  );
  const desktop = snapshot(200, "https://example.com/oak", desktopHtml, {});

  it("finds nothing when both versions match", () => {
    expect(compareSnapshots(snapshot(200, "https://example.com/oak", desktopHtml, {}), desktop)).toEqual({ differences: [], severity: null });
  });

  it("lists what the mobile version lacks", () => {
    const mobile = snapshot(
      200,
      "https://example.com/oak",
      page(`<p>${words(120)}</p><a href="/p1">p</a>`, `<title>Oak lamp</title><link rel="canonical" href="https://example.com/oak">`),
      {},
    );
    const { differences, severity } = compareSnapshots(mobile, desktop);
    expect(severity).toBe("medium");
    expect(differences.join("\n")).toMatch(/mobile is missing structured data: Offer, Product/);
    expect(differences.join("\n")).toMatch(/mobile has no h1/);
    expect(differences.join("\n")).toMatch(/mobile has \d+ words of text vs \d+ on desktop/);
    expect(differences.join("\n")).toMatch(/mobile has 1 internal links vs 30 on desktop/);
    expect(differences.join("\n")).toMatch(/meta description differs/);
  });

  it("rates a mobile-only noindex or error as high", () => {
    const noindex = snapshot(200, "https://example.com/oak", desktopHtml.replace("<title>", '<meta name="robots" content="noindex"><title>'), {});
    expect(compareSnapshots(noindex, desktop).severity).toBe("high");
    expect(compareSnapshots(snapshot(500, "https://example.com/oak", "", {}), desktop).severity).toBe("high");
  });

  it("ignores small text differences", () => {
    const mobile = snapshot(200, "https://example.com/oak", desktopHtml.replace(words(400), words(350)), {});
    expect(compareSnapshots(mobile, desktop).differences).toEqual([]);
  });
});

describe("analyzeSite device parity", () => {
  it("flags a page whose mobile version drops content, and records the comparison", async () => {
    const server = http.createServer((req, res) => {
      const mobile = /Mobile/.test(String(req.headers["user-agent"]));
      res.setHeader("content-type", "text/html");
      res.end(
        page(
          `<h1>Hi</h1><p>${mobile ? words(50) : words(500)}</p>`,
          `<title>Home page title here</title><meta name="description" content="A description that is long enough for the check to pass.">`,
        ),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
      const issue = report.pages[0].issues.find((i) => i.code === "MOBILE_DESKTOP_MISMATCH");
      expect(issue?.severity).toBe("medium");
      expect(issue?.message).toMatch(/mobile has \d+ words of text vs \d+ on desktop/);
      expect(report.deviceParity?.crawledAs).toBe("mobile");
      expect(report.deviceParity?.pages).toHaveLength(1);
      // The crawl itself saw the mobile version.
      expect(report.pages[0].checks.wordCount).toBeLessThan(100);

      const noProbes = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(noProbes.deviceParity).toBeUndefined();
      const desktop = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false, device: "desktop" });
      expect(desktop.pages[0].checks.wordCount).toBeGreaterThan(400);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("robotsEvaluationAgent", () => {
  it("judges robots.txt as Googlebot unless the user agent names a crawler", () => {
    expect(robotsEvaluationAgent(undefined)).toBe("Googlebot");
    expect(robotsEvaluationAgent("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36")).toBe("Googlebot");
    expect(robotsEvaluationAgent("bingbot/2.0")).toBe("bingbot/2.0");
    expect(robotsEvaluationAgent("Mozilla/5.0 (compatible; MyCrawlerBot/1.0)")).toBe("MyCrawlerBot");
  });

  it("uses a Googlebot group that differs from the * group", () => {
    const groups = [
      { userAgents: ["*"], rules: [{ type: "disallow" as const, path: "/" }] },
      { userAgents: ["googlebot"], rules: [{ type: "allow" as const, path: "/" }] },
    ];
    expect(checkUrlAgainstRobots("https://example.com/a", robotsEvaluationAgent(undefined), groups as never)).toEqual([]);
    const blocked = checkUrlAgainstRobots("https://example.com/a", "SomeBrowser", groups as never);
    expect(blocked[0]?.code).toBe("ROBOTS_DISALLOWS_URL");
  });
});
