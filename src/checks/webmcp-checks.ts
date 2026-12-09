import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";
import { fullText, walkElements, type DomNode } from "./a11y-checks.js";

// AGENT_WEBMCP_INCOMPLETE (spec v0.9 §2.3). WebMCP is a Chrome origin-trial API:
// this check only reviews declarations that exist. It never flags their absence.

const NON_PARAM_INPUT_TYPES = new Set(["hidden", "submit", "button", "image", "reset"]);
const NON_JS_SCRIPT_TYPE = /json|importmap|template|text\/(?!javascript|ecmascript)/i;
const LEGACY_NAVIGATOR = /navigator\s*\.\s*modelContext\b/;
const LEGACY_PROVIDE_CONTEXT = /\bprovideContext\s*\(/;

function nonEmpty(v: string | undefined): boolean {
  return v !== undefined && v.trim() !== "";
}

function isParamField(el: DomNode): boolean {
  if (el.name === "select" || el.name === "textarea") return true;
  if (el.name !== "input") return false;
  return !NON_PARAM_INPUT_TYPES.has((el.attribs?.type ?? "").trim().toLowerCase());
}

/** P2: the caller gates it. */
export function checkWebMcp($: CheerioAPI): Issue[] {
  const labelFor = new Set<string>();
  const formsMissingDescription: DomNode[] = [];
  const params: Array<{ el: DomNode; inLabel: boolean }> = [];
  let navigatorRefs = 0;
  let provideContextRefs = 0;

  walkElements($, (el, ctx) => {
    const a = el.attribs ?? {};
    if (el.name === "label" && nonEmpty(a.for)) labelFor.add(a.for.trim());
    if (el.name === "form" && a.toolname !== undefined && !nonEmpty(a.tooldescription)) {
      formsMissingDescription.push(el);
    }
    if (ctx.form && ctx.form.attribs?.toolname !== undefined && isParamField(el)) {
      const described = nonEmpty(a.toolparamdescription) || nonEmpty(a["aria-label"])
        || nonEmpty(a["aria-labelledby"]) || nonEmpty(a.title);
      if (!described) params.push({ el, inLabel: ctx.label !== null });
    }
    if (el.name === "script" && a.src === undefined && !NON_JS_SCRIPT_TYPE.test(a.type ?? "")) {
      const code = fullText(el);
      if (LEGACY_NAVIGATOR.test(code)) navigatorRefs++;
      if (LEGACY_PROVIDE_CONTEXT.test(code)) provideContextRefs++;
    }
  });

  // label[for] can appear after the field, so resolve once the walk is done.
  const undescribedParams = params.filter(({ el, inLabel }) => {
    if (inLabel) return false;
    const id = el.attribs?.id?.trim();
    return !(id && labelFor.has(id));
  });

  const problems: string[] = [];
  if (formsMissingDescription.length > 0) {
    problems.push(`${formsMissingDescription.length} form(s) with toolname have no tooldescription`);
  }
  if (undescribedParams.length > 0) {
    problems.push(`${undescribedParams.length} tool parameter(s) have neither toolparamdescription nor a label`);
  }
  if (navigatorRefs > 0) {
    problems.push(`${navigatorRefs} inline script(s) use navigator.modelContext, which was removed in Chrome 152 (now document.modelContext)`);
  }
  if (provideContextRefs > 0) {
    problems.push(`${provideContextRefs} inline script(s) call provideContext(), which was removed in Chrome 147`);
  }
  if (problems.length === 0) return [];
  return [{
    code: "AGENT_WEBMCP_INCOMPLETE",
    severity: "low",
    message: `WebMCP declarations on this page are incomplete: ${problems.join("; ")}.`,
    recommendation: "Complete your WebMCP declarations so agents know what each tool and parameter does, and update to the current document.modelContext API.",
  }];
}
