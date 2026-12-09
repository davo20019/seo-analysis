import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configDir } from "../src/config-dir.js";

const none = () => false;

describe("configDir", () => {
  it("honors SEO_AUDIT_HOME first", () => {
    expect(configDir({ SEO_AUDIT_HOME: "/custom" }, "linux", "/home/u", none)).toBe("/custom");
  });

  it("keeps an existing ~/.config/seo-audit on any OS", () => {
    const legacy = join("C:\\Users\\u", ".config", "seo-audit");
    expect(configDir({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32", "C:\\Users\\u", (p) => p === legacy)).toBe(legacy);
  });

  it("uses LOCALAPPDATA on Windows", () => {
    expect(configDir({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\Users\\u", none)).toBe(join("C:\\L", "seo-audit"));
  });

  it("uses XDG_CONFIG_HOME, else ~/.config, elsewhere", () => {
    expect(configDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/u", none)).toBe(join("/x", "seo-audit"));
    expect(configDir({}, "darwin", "/Users/u", none)).toBe(join("/Users/u", ".config", "seo-audit"));
  });
});
