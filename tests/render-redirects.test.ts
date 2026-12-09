import { describe, it, expect } from "vitest";

import { buildRedirectChain } from "../src/render.js";

type FakeRequest = {
  url: () => string;
  redirectedFrom: () => FakeRequest | null;
  response: () => Promise<{ status: () => number } | null>;
};

const req = (url: string, from: FakeRequest | null, status: number): FakeRequest => ({
  url: () => url,
  redirectedFrom: () => from,
  response: async () => ({ status: () => status }),
});

describe("buildRedirectChain", () => {
  it("returns an empty chain when there was no redirect", async () => {
    expect(await buildRedirectChain(req("https://x/", null, 200))).toEqual([]);
  });

  it("walks redirectedFrom() back to the first request", async () => {
    const first = req("http://x/a", null, 301);
    const second = req("https://x/a", first, 302);
    const final = req("https://x/a/", second, 200);
    expect(await buildRedirectChain(final)).toEqual([
      { fromUrl: "http://x/a", toUrl: "https://x/a", status: 301 },
      { fromUrl: "https://x/a", toUrl: "https://x/a/", status: 302 },
    ]);
  });
});
