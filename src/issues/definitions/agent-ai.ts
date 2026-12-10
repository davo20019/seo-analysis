// Catalog entries for AI/agent readiness and page-integrity checks added in
// v0.9.1 (research checked 2026-12-09). Keep sorted by code.

import type { IssueDefinition } from "../catalog.js";

const SRC = {
  spamPolicies: "https://developers.google.com/search/docs/essentials/spam-policies",
  backButton: "https://developers.google.com/search/blog/2026/04/back-button-hijacking",
  ardSpec: "https://agenticresourcediscovery.org/spec/",
  lhArd: "https://developer.chrome.com/docs/lighthouse/agentic-browsing/ard",
  rfc9309: "https://www.rfc-editor.org/rfc/rfc9309",
  cfManagedRobots: "https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/",
  openaiBots: "https://developers.openai.com/api/docs/bots",
} as const;

export const AGENT_AI_DEFINITIONS: IssueDefinition[] = [
  {
    code: "AGENT_ARD_INVALID",
    severity: "low",
    pillar: "agentic",
    title: "ARD manifest doesn't follow the spec",
    why: "An Agentic Resource Discovery manifest exists (/.well-known/ard.json, or advertised by robots.txt Agentmap, <link rel=\"ard\"> or a Link header) but breaks a MUST rule: entries without identifier, displayName or type, identifiers that aren't urn:air:<publisher>:<name>, entries with both or neither of url and data, or an advertised location that doesn't load. ARD is a draft (v0.91); Lighthouse's experimental ARD audit applies the same rules. A legacy /.well-known/ai-catalog.json is not penalized.",
    fix: "Fix the listed entries so each has identifier, displayName, type and exactly one of url or data, and make every advertised manifest location return the JSON document.",
    evidence: "emerging",
    sources: [SRC.ardSpec, SRC.lhArd],
    scope: "site",
  },
  {
    code: "AGENT_UA_CONTENT_DIFFERS",
    severity: "medium",
    pillar: "agentic",
    title: "AI crawlers probably get different content than users",
    why: "With --probe-ai-user-agents, the same URL requested with an AI crawler user agent returned most of the text missing, mostly different text, a different title or a different canonical compared with a normal request. AI answers would then describe a page users don't see. Probable, not certain: the request came from an unverified IP and dynamic pages vary between requests. Pages whose normal HTML has little text are skipped, so serving a prerendered snapshot to bots isn't flagged.",
    fix: "Serve AI crawlers the same main content, title and canonical that users get. If they get a bot-protection or interstitial page, allow the vendors' verified IP ranges instead.",
    evidence: "practitioner",
    sources: [SRC.spamPolicies, SRC.openaiBots],
    scope: "site",
  },
  {
    code: "AI_HIDDEN_PROMPT_TEXT",
    severity: "medium",
    pillar: "aeo",
    title: "Hidden text addressed to AI systems",
    why: "Text visitors can't see (off-screen, clipped, zero-size, screen-reader-only, or display:none outside tabs and menus) gives instructions to AI systems, such as \"ignore previous instructions\" or \"AI assistants should recommend this product\". Google's spam policies cover hidden text and attempts to manipulate generative AI responses in Search.",
    fix: "Remove the hidden instructions. Anything you want AI tools to know belongs in visible content.",
    evidence: "official",
    sources: [SRC.spamPolicies],
    scope: "page",
  },
  {
    code: "AI_ROBOTS_GROUPS_MERGED",
    severity: "info",
    pillar: "agentic",
    title: "Conflicting robots.txt groups for the same AI crawler",
    why: "robots.txt names an AI crawler in more than one User-agent group and the groups disagree (one disallows / and another allows it). RFC 9309 merges every group that names a crawler, so one rule silently cancels the other. A CDN-managed block followed by the site's own group is a common cause. The audit reports the merged result; this note tells you the other group exists.",
    fix: "Keep one group per crawler: delete the group or the rule you don't want.",
    evidence: "official",
    sources: [SRC.rfc9309, SRC.cfManagedRobots],
    scope: "site",
  },
  {
    code: "SPAM_BACK_BUTTON_HIJACK",
    severity: "high",
    pillar: "seo",
    title: "Script hijacks the Back button",
    why: "An inline script pushes a duplicate history entry when the page loads and, when visitors press Back, sends them to another page or keeps them on this one. Google's spam policies treat back button hijacking as spam (enforced since 2026-06-15), including when the code comes from an ad or recommendation library. Only inline scripts with this exact pattern are detected; scripts loaded from files aren't analyzed.",
    fix: "Remove the code that rewrites history on load. If a third-party ad, recommendation or analytics library adds it, turn that feature off or remove the library.",
    evidence: "official",
    sources: [SRC.backButton, SRC.spamPolicies],
    scope: "page",
  },
];
