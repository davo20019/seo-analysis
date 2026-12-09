import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Directory for seo-audit's local state (saved crawls, service-account key).
 *
 * Resolution order:
 * 1. SEO_AUDIT_HOME, if set
 * 2. ~/.config/seo-audit, if it already exists (keeps existing installs working on every OS)
 * 3. Windows: %LOCALAPPDATA%\seo-audit (falls back to %APPDATA%, then ~/AppData/Local)
 * 4. Elsewhere: $XDG_CONFIG_HOME/seo-audit, else ~/.config/seo-audit
 */
export function configDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  exists: (path: string) => boolean = existsSync,
): string {
  if (env.SEO_AUDIT_HOME) return env.SEO_AUDIT_HOME;

  const legacy = join(home, ".config", "seo-audit");
  if (exists(legacy)) return legacy;

  if (platform === "win32") {
    const base = env.LOCALAPPDATA || env.APPDATA || join(home, "AppData", "Local");
    return join(base, "seo-audit");
  }

  const xdg = env.XDG_CONFIG_HOME;
  return join(xdg && xdg.length > 0 ? xdg : join(home, ".config"), "seo-audit");
}
