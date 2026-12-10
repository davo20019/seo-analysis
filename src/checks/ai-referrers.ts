// AI assistant referrers: hosts (log Referer headers) and GA4 session sources
// that mean a person followed a link from an AI assistant's answer.

const AI_REFERRER_HOSTS: Array<[string, string]> = [
  ["chatgpt.com", "chatgpt"],
  ["chat.openai.com", "chatgpt"],
  ["perplexity.ai", "perplexity"],
  ["copilot.microsoft.com", "copilot"],
  ["gemini.google.com", "gemini"],
  ["bard.google.com", "gemini"],
  ["claude.ai", "claude"],
  ["meta.ai", "meta-ai"],
  ["chat.mistral.ai", "mistral"],
  ["chat.deepseek.com", "deepseek"],
  ["grok.com", "grok"],
  ["you.com", "you"],
  ["phind.com", "phind"],
  ["poe.com", "poe"],
];

/** Bare GA4 sessionSource values that some assistants set through utm_source. */
const AI_SOURCE_NAMES = new Map<string, string>([
  ["chatgpt", "chatgpt"],
  ["openai", "chatgpt"],
  ["perplexity", "perplexity"],
  ["copilot", "copilot"],
  ["gemini", "gemini"],
  ["claude", "claude"],
]);

/** Assistant name for a host (or a URL), or null. Subdomains match (www.perplexity.ai). */
export function aiReferrerSource(hostOrUrl: string): string | null {
  let host = hostOrUrl.trim().toLowerCase();
  if (!host || host === "-") return null;
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname;
    } catch {
      return null;
    }
  } else {
    host = host.split("/")[0].split(":")[0];
  }
  for (const [domain, name] of AI_REFERRER_HOSTS) {
    if (host === domain || host.endsWith(`.${domain}`)) return name;
  }
  return null;
}

/** Assistant name for a GA4 sessionSource value (a host or a utm_source name), or null. */
export function aiSessionSource(source: string): string | null {
  const value = source.trim().toLowerCase();
  return aiReferrerSource(value) ?? AI_SOURCE_NAMES.get(value) ?? null;
}

/** RE2 pattern (GA4 FULL_REGEXP, case-insensitive) matching the sources above. */
export function ga4AiSourcePattern(): string {
  const hosts = AI_REFERRER_HOSTS.map(([domain]) => domain.replace(/\./g, "\\."));
  return `(.*\\.)?(${hosts.join("|")})|${[...AI_SOURCE_NAMES.keys()].join("|")}`;
}
