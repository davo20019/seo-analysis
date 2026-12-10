// Playwright is an OPTIONAL peer dependency: only --render and --pdf-report
// need it. Everything that launches Chromium should go through this module
// so a missing package or browser binary produces one clear, actionable error
// instead of a module-resolution stack trace.
import type { Browser, BrowserType, LaunchOptions } from "playwright";

export const PLAYWRIGHT_INSTALL_HINT = "Install with: npm i playwright && npx playwright install chromium";

/** An optional dependency (Playwright, Chromium, Lighthouse) is not installed. */
export class MissingDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingDependencyError";
  }
}

type PlaywrightModule = { chromium: BrowserType };
type Importer = () => Promise<PlaywrightModule>;

const defaultImporter: Importer = () => import("playwright") as Promise<PlaywrightModule>;

function isModuleNotFound(error: unknown, pkg: string): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (!err) return false;
  if (err.code === "ERR_MODULE_NOT_FOUND" || err.code === "MODULE_NOT_FOUND") {
    return (err.message ?? "").includes(pkg);
  }
  return false;
}

/** Dynamically import Playwright and return its chromium BrowserType. */
export async function loadChromium(importer: Importer = defaultImporter): Promise<BrowserType> {
  let mod: PlaywrightModule;
  try {
    mod = await importer();
  } catch (error) {
    if (isModuleNotFound(error, "playwright")) {
      throw new MissingDependencyError(
        `Playwright is not installed (needed for --render and --pdf-report). ${PLAYWRIGHT_INSTALL_HINT}`,
      );
    }
    throw error;
  }
  return mod.chromium;
}

function isMissingBrowser(error: unknown): boolean {
  const message = (error as Error | null)?.message ?? "";
  return /Executable doesn't exist|playwright install|browserType\.launch: .*not found/i.test(message);
}

/** Launch headless Chromium, translating "browser not downloaded" into a clear error. */
export async function launchChromium(
  options: LaunchOptions = {},
  importer: Importer = defaultImporter,
): Promise<Browser> {
  const chromium = await loadChromium(importer);
  try {
    return await chromium.launch(options);
  } catch (error) {
    if (!isMissingBrowser(error)) throw error;
    // Playwright's own Chromium is missing (often a version mismatch after an
    // upgrade). Fall back to a Chrome the machine already has: CHROME_PATH, then
    // the installed Google Chrome channel.
    const fallbacks: LaunchOptions[] = [];
    if (process.env.CHROME_PATH) fallbacks.push({ ...options, executablePath: process.env.CHROME_PATH });
    fallbacks.push({ ...options, channel: "chrome" });
    for (const fallback of fallbacks) {
      try {
        return await chromium.launch(fallback);
      } catch {
        // try the next one
      }
    }
    throw new MissingDependencyError(
      `Playwright's Chromium browser is not installed and no system Chrome was found. ${PLAYWRIGHT_INSTALL_HINT}`,
    );
  }
}
