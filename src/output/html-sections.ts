// HTML sections for the assessment (scorecards, action plan, root causes,
// policy panel, protocol inventory, blind spots). Every value is escaped and
// every link goes through safeHref.

import type { Assessment, Finding } from "../assess/index.js";

export interface HtmlHelpers {
  escapeHtml: (s: string) => string;
  linkTo: (url: string) => string;
  safeHref: (url: string) => string | null;
}

const BUCKET_TITLE = { "fix-first": "Fix first", next: "Next", later: "Later" } as const;
const EVIDENCE_LABEL = { official: "Official", emerging: "Emerging", practitioner: "Practitioner" } as const;

export const ASSESSMENT_STYLES = `
  .badge.info { background: #e0f2fe; color: #075985; }
  .badge.pass, .badge.adopted, .badge.accessible { background: #dcfce7; color: #166534; }
  .badge.fail, .badge.broken, .badge.blocked { background: #fee2e2; color: #991b1b; }
  .badge.partially-blocked { background: #fef3c7; color: #92400e; }
  .badge.not-checked, .badge.not-present { background: #f3f4f6; color: #374151; }
  .badge.evidence { background: #ede9fe; color: #5b21b6; }
  .caption { font-size: 13px; color: #6b7280; margin-top: 4px; }
  ol.plan li { margin: 8px 0; }
`;

function evidenceBadge(h: HtmlHelpers, e: Finding["evidence"]): string {
  return e ? `<span class="badge evidence">${EVIDENCE_LABEL[e]}</span>` : "";
}

export function renderScorecards(a: Assessment, h: HtmlHelpers): string {
  const { seo, aeo, agent } = a.scorecards;
  const gates = aeo.gates
    .map((g) => `<tr><td>${h.escapeHtml(g.label)}</td><td><span class="badge ${g.status}">${g.status}</span></td><td>${h.escapeHtml(g.detail)}</td></tr>`)
    .join("");
  return `<div class="grid">
<div class="card"><div class="label">Search foundations (SEO)</div><div class="value">${seo.score}/100</div><div class="caption">${h.escapeHtml(seo.caption)}</div></div>
<div class="card"><div class="label">AI search readiness (AEO)</div><div class="value"><span class="badge ${aeo.status}">${aeo.status}</span> ${aeo.score}/100</div><div class="caption">${h.escapeHtml(aeo.caption)}${aeo.capped ? " Extractability is capped at 40 while a gate fails." : ""}</div></div>
<div class="card"><div class="label">Agent usability</div><div class="value">${agent.score}/100</div><div class="caption">${h.escapeHtml(agent.caption)}</div></div>
</div>
<h3>AI search readiness gates</h3>
<table><thead><tr><th>Gate</th><th>Status</th><th>Detail</th></tr></thead><tbody>${gates}</tbody></table>`;
}

export function renderActionPlan(a: Assessment, h: HtmlHelpers): string {
  if (a.actionPlan.length === 0) return `<p class="muted">No actionable findings.</p>`;
  const parts: string[] = [];
  for (const bucket of ["fix-first", "next", "later"] as const) {
    const items = a.actionPlan.filter((x) => x.bucket === bucket);
    if (items.length === 0) continue;
    const lis = items
      .map((x) => {
        const where = x.scope === "site" ? "site-wide" : x.scope === "site-wide" ? `site-wide, ${x.pages} pages` : `${x.pages} page(s)`;
        const rc = x.rootCauses.length ? ` <span class="muted">Root cause: ${x.rootCauses.map((id) => `<a href="#${id}">${id}</a>`).join(", ")}</span>` : "";
        return `<li value="${x.rank}"><span class="badge ${x.severity}">${x.severity}</span> ${evidenceBadge(h, x.evidence)} <strong>${h.escapeHtml(x.title)}</strong> <code>${h.escapeHtml(x.code)}</code> <span class="muted">(${where})</span><br>Fix: ${h.escapeHtml(x.fix)}${rc}</li>`;
      })
      .join("\n");
    parts.push(`<h3>${BUCKET_TITLE[bucket]}</h3>\n<ol class="plan">${lis}</ol>`);
  }
  return parts.join("\n");
}

export function renderRootCauses(a: Assessment, h: HtmlHelpers): string {
  if (a.rootCauses.length === 0) return `<p class="muted">No shared causes found.</p>`;
  return a.rootCauses
    .map((g) => {
      const list =
        g.kind === "site-wide"
          ? (g.exceptions ?? []).length === 0
            ? `<p class="muted">Every crawled HTML page.</p>`
            : `<p class="muted">Every crawled HTML page except:</p><ul>${(g.exceptions ?? []).map((u) => `<li>${h.linkTo(u)}</li>`).join("")}</ul>`
          : `<ul>${g.urls.map((u) => `<li>${h.linkTo(u)}</li>`).join("")}</ul>`;
      return `<details id="${g.id}" open>
<summary>${g.id} · ${h.escapeHtml(g.kind)} · ${h.escapeHtml(g.label)} · ${g.codes.map((c) => `<code>${h.escapeHtml(c)}</code>`).join(" ")} · ${g.count} page(s)</summary>
<p>${h.escapeHtml(g.cause)}</p>
<p><strong>Fix:</strong> ${h.escapeHtml(g.fix)}</p>
${list}
</details>`;
    })
    .join("\n");
}

export function renderPolicyPanel(a: Assessment, h: HtmlHelpers): string {
  const p = a.policy;
  const cell = (c: { state: string; signals: string[] }) =>
    `${h.escapeHtml(c.state)}${c.signals.length ? `<br><span class="muted">${c.signals.map(h.escapeHtml).join("<br>")}</span>` : ""}`;
  const table = p.available
    ? `<table><thead><tr><th>Vendor</th><th>Training</th><th>Search</th><th>User fetch</th><th>Agent</th></tr></thead><tbody>${p.rows
        .map((r) => `<tr><td>${h.escapeHtml(r.vendor)}</td><td>${cell(r.training)}</td><td>${cell(r.search)}</td><td>${cell(r.user)}</td><td>${h.escapeHtml(r.agent.state)}</td></tr>`)
        .join("")}</tbody></table>`
    : `<p class="muted">No robots.txt AI policy data in this report (saved by an older version). Re-run the audit to fill the matrix.</p>`;
  const cs = p.contentSignals
    ? `<p class="muted">Content-Signal: search=${h.escapeHtml(p.contentSignals.search)} · ai-train=${h.escapeHtml(p.contentSignals.aiTrain)} · ai-input=${h.escapeHtml(p.contentSignals.aiInput)}</p>`
    : "";
  const usage = p.contentUsage.length ? `<p class="muted">Content-Usage: ${p.contentUsage.map(h.escapeHtml).join("; ")}</p>` : "";
  const aipref = p.usageAiTrainingGroup ? `<p class="muted">robots.txt has a <code>User-agent: __usage_ai-training</code> group.</p>` : "";
  const fmt = (xs: Array<{ value: string; pages: number }>) => (xs.length ? xs.map((x) => `${h.escapeHtml(x.value)} (${x.pages})`).join(", ") : "none");
  const bing = p.bing
    ? `<p class="muted">Bing: ai-training ${fmt(p.bing.aiTraining)} · ai-grounding ${fmt(p.bing.aiGrounding)} · legacy noarchive/nocache ${fmt(p.bing.legacy)}</p>`
    : "";
  const snippetList = p.snippetOptOutUrls.length ? `<ul>${p.snippetOptOutUrls.map((u) => `<li>${h.linkTo(u)}</li>`).join("")}</ul>` : "";
  return `${table}
${cs}${usage}${aipref}${bing}
<p class="muted">Pages with a snippet opt-out: ${p.snippetOptOutPages}</p>${snippetList}
<ul>${p.notes.map((n) => `<li>${h.escapeHtml(n)}</li>`).join("")}</ul>`;
}

export function renderProtocols(a: Assessment, h: HtmlHelpers): string {
  const rows = a.scorecards.agent.protocols
    .map(
      (r) =>
        `<tr><td>${h.escapeHtml(r.name)}</td><td><span class="badge ${r.state}">${r.state}</span></td><td>${evidenceBadge(h, r.evidence)}</td><td>${h.escapeHtml(r.consumers)}</td><td>${h.escapeHtml(r.detail)}</td></tr>`,
    )
    .join("");
  const edge = a.scorecards.agent.edgeProbe;
  return `<p class="muted">${h.escapeHtml(a.scorecards.agent.protocolsCaption)}</p>
<table><thead><tr><th>Protocol</th><th>State</th><th>Evidence</th><th>Who uses it</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table>
<p><strong>CDN/WAF response to AI crawler user agents:</strong> <span class="badge ${edge.status}">${edge.status}</span> ${h.escapeHtml(edge.detail)}</p>`;
}

export function renderBlindSpots(a: Assessment, h: HtmlHelpers): string {
  const render = a.render.suggested
    ? `<p>These pages look client-rendered; re-run with <code>--render</code>: ${a.render.candidates.map(h.linkTo).join(", ")}</p>`
    : "";
  const renderOnly = a.renderOnly.length
    ? `<p>Not checked without <code>--render</code>:</p><ul>${a.renderOnly
        .map((r) => `<li><code>${h.escapeHtml(r.code)}</code> <span class="badge not-checked">needs --render</span> ${h.escapeHtml(r.detail)}</li>`)
        .join("")}</ul>`
    : "";
  return `<ul>${a.blindSpots.map((b) => `<li>${h.escapeHtml(b)}</li>`).join("")}</ul>${render}${renderOnly}`;
}

/** Full findings list: every code, site-wide codes collapsed to their exceptions. */
export function renderFindings(a: Assessment, h: HtmlHelpers): string {
  if (a.findings.length === 0) return `<p class="muted">No issues found.</p>`;
  return a.findings
    .map((f) => {
      const where = f.siteWide ? `site-wide (${f.urls.length} pages)` : f.scope === "site" ? "site-wide" : `${f.urls.length} page(s)`;
      const sources = f.sources
        .map((s) => {
          const href = h.safeHref(s);
          return href ? `<a href="${href}">source</a>` : h.escapeHtml(s);
        })
        .join(" · ");
      let body: string;
      if (f.scope === "site") {
        body = `<ul>${f.messages.map((m) => `<li>${h.escapeHtml(m.message)}</li>`).join("")}</ul>`;
      } else if (f.siteWide) {
        const ex = f.siteWide.exceptions;
        const others = f.messages.filter((m) => m.message !== f.siteWide!.message);
        body = `<p>${h.escapeHtml(f.siteWide.message)} — on all ${f.siteWide.htmlPages} crawled HTML pages${ex.length ? " except:" : "."}</p>${
          ex.length ? `<ul>${ex.map((u) => `<li>${h.linkTo(u)}</li>`).join("")}</ul>` : ""
        }${others.map((m) => `<p>${h.escapeHtml(m.message)}</p><ul>${m.urls.map((u) => `<li>${h.linkTo(u)}</li>`).join("")}</ul>`).join("")}`;
      } else {
        body = f.messages
          .map((m) => `<p>${h.escapeHtml(m.message)} <span class="muted">(${m.urls.length})</span></p><ul>${m.urls.map((u) => `<li>${h.linkTo(u)}</li>`).join("")}</ul>`)
          .join("");
      }
      return `<details>
<summary><span class="badge ${f.severity}">${f.severity}</span> ${evidenceBadge(h, f.evidence)} <code>${h.escapeHtml(f.code)}</code> — ${h.escapeHtml(f.title)} <span class="muted">(${where})</span></summary>
${f.why ? `<p>${h.escapeHtml(f.why)}</p>` : ""}
<p class="muted">Fix: ${h.escapeHtml(f.fix)}${sources ? ` · ${sources}` : ""}</p>
${(() => {
  const ro = a.renderOnly.find((r) => r.code === f.code);
  return ro ? `<p><span class="badge not-checked">needs --render</span> ${h.escapeHtml(ro.detail)}</p>` : "";
})()}
${body}
</details>`;
    })
    .join("\n");
}
