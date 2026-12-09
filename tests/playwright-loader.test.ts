import { describe, expect, it } from "vitest";

import {
  MissingDependencyError,
  PLAYWRIGHT_INSTALL_HINT,
  launchChromium,
  loadChromium,
} from "../src/playwright-loader.js";

function moduleNotFound(): Error {
  const err = new Error("Cannot find package 'playwright' imported from x") as Error & { code: string };
  err.code = "ERR_MODULE_NOT_FOUND";
  return err;
}

describe("playwright-loader", () => {
  it("explains how to install Playwright when the package is missing", async () => {
    const p = loadChromium(async () => { throw moduleNotFound(); });
    await expect(p).rejects.toBeInstanceOf(MissingDependencyError);
    await expect(loadChromium(async () => { throw moduleNotFound(); })).rejects.toThrow(PLAYWRIGHT_INSTALL_HINT);
    expect(PLAYWRIGHT_INSTALL_HINT).toBe("Install with: npm i playwright && npx playwright install chromium");
  });

  it("explains how to install Chromium when the browser binary is missing", async () => {
    const fakeChromium = {
      launch: async () => {
        throw new Error("browserType.launch: Executable doesn't exist at /x/chrome-mac/Chromium\n Looks like Playwright was just installed");
      },
    };
    const p = launchChromium({}, async () => ({ chromium: fakeChromium }) as never);
    await expect(p).rejects.toBeInstanceOf(MissingDependencyError);
    await expect(launchChromium({}, async () => ({ chromium: fakeChromium }) as never)).rejects.toThrow(
      /Chromium.*Install with: npm i playwright && npx playwright install chromium/s,
    );
  });

  it("rethrows unrelated errors untouched", async () => {
    await expect(loadChromium(async () => { throw new Error("boom"); })).rejects.toThrow(/^boom$/);
  });

  it("returns chromium from the module", async () => {
    const chromium = { launch: async () => "browser" };
    expect(await loadChromium(async () => ({ chromium }) as never)).toBe(chromium);
  });
});
