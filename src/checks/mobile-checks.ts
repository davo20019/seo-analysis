import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";

export function checkViewportMeta($: CheerioAPI): Issue[] {
  const content = $('meta[name="viewport"]').attr("content");

  if (!content) {
    return [{
      code: "MOBILE_VIEWPORT_MISSING",
      severity: "medium",
      message: "Page has no viewport meta tag — mobile browsers will render at desktop width.",
      recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> inside <head>.',
    }];
  }

  const props = parseViewportContent(content);
  const issues: Issue[] = [];

  if (props.get("width") !== "device-width") {
    issues.push({
      code: "MOBILE_VIEWPORT_WEAK",
      severity: "medium",
      message: "Viewport meta is missing width=device-width — page will not scale to the device.",
      recommendation: 'Use content="width=device-width, initial-scale=1".',
    });
  }

  const userScalable = props.get("user-scalable");
  const maxScaleRaw = props.get("maximum-scale");
  const maxScale = maxScaleRaw !== undefined ? parseFloat(maxScaleRaw) : NaN;
  const reasons: string[] = [];
  if (userScalable === "no" || userScalable === "0") reasons.push(`user-scalable=${userScalable}`);
  if (Number.isFinite(maxScale) && maxScale < MIN_MAXIMUM_SCALE) reasons.push(`maximum-scale=${maxScaleRaw}`);
  if (reasons.length > 0) {
    issues.push({
      code: "MOBILE_VIEWPORT_LOCKS_ZOOM",
      severity: "medium",
      message: `Viewport restricts zoom (${reasons.join(", ")}), which fails WCAG 1.4.4 (Resize Text) and Lighthouse's meta-viewport audit (maximum-scale must be at least 5).`,
      recommendation: "Remove user-scalable=no and any maximum-scale below 5 so users can zoom.",
    });
  }

  return issues;
}

/** Lighthouse's meta-viewport audit fails any maximum-scale below 5. */
const MIN_MAXIMUM_SCALE = 5;

/**
 * Parses viewport content into lower-cased key → value pairs. Accepts `,` or `;`
 * separators and whitespace around `=`, as browsers do.
 */
export function parseViewportContent(content: string): Map<string, string> {
  const props = new Map<string, string>();
  for (const part of content.split(/[,;]/)) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim().toLowerCase();
    if (key) props.set(key, value);
  }
  return props;
}
