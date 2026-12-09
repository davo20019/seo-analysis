import { describe, it, expect } from "vitest";
import { load } from "cheerio";
import { checkWebMcp } from "../../src/checks/webmcp-checks.js";

describe("checkWebMcp", () => {
  it("never flags a page without WebMCP", () => {
    const $ = load(`<html><body><form><input name="q"></form><script>console.log("hi")</script></body></html>`);
    expect(checkWebMcp($)).toEqual([]);
  });

  it("stays silent on complete declarations using the current API", () => {
    const $ = load(`<html><body>
      <form toolname="search_flights" tooldescription="Search flights by route and date">
        <input name="from" toolparamdescription="Origin airport code">
        <label for="to">Destination</label><input id="to" name="to">
        <label>Date <input name="date" type="date"></label>
        <input name="pax" aria-label="Passengers">
        <span id="cl">Cabin</span><select name="cabin" aria-labelledby="cl"></select>
        <input type="hidden" name="csrf"><button type="submit">Go</button>
      </form>
      <script>document.modelContext.registerTool({ name: "x" });</script>
      <script src="/app.js"></script>
    </body></html>`);
    expect(checkWebMcp($)).toEqual([]);
  });

  it("flags missing tool descriptions, undescribed params and deprecated APIs", () => {
    const $ = load(`<html><body>
      <form toolname="book" tooldescription="  "><input name="seat"><select name="cls"></select></form>
      <script>if (navigator.modelContext) navigator.modelContext.provideContext({ tools: [] });</script>
    </body></html>`);
    const issues = checkWebMcp($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("AGENT_WEBMCP_INCOMPLETE");
    expect(issues[0].severity).toBe("low");
    expect(issues[0].message).toContain("1 form");
    expect(issues[0].message).toContain("2 tool parameter");
    expect(issues[0].message).toContain("navigator.modelContext");
    expect(issues[0].message).toContain("provideContext()");
    expect(issues[0].recommendation).toContain("document.modelContext");
  });

  it("ignores deprecated API names in JSON-LD and external scripts", () => {
    const $ = load(`<script type="application/ld+json">{"x":"navigator.modelContext"}</script><script src="/navigator.modelContext.js"></script>`);
    expect(checkWebMcp($)).toEqual([]);
  });
});
