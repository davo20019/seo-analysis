import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync, readdirSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runAutomatedSetup, type SetupDeps } from "../src/gsc-setup.js";

const PROJECT = "proj-1";
const EMAIL = `seo-audit-bot@${PROJECT}.iam.gserviceaccount.com`;

function keyJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "service_account",
    client_email: EMAIL,
    private_key_id: "abc123",
    private_key: "-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----\n",
    ...over,
  });
}

function harness(opts: { activeKeyIds?: string[]; listFails?: boolean } = {}) {
  const base = mkdtempSync(join(tmpdir(), "seoaudit-gsc-"));
  const keyDir = join(base, "seo-audit");
  const keyPath = join(keyDir, "gsc-key.json");
  const calls: string[][] = [];
  const logs: string[] = [];
  const deps: SetupDeps = {
    keyDir,
    keyPath,
    log: (l) => logs.push(l),
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args.includes("create") && args.includes("keys")) {
        const out = args[args.indexOf("create") + 1];
        writeFileSync(out, keyJson({ private_key_id: "new999" }));
        return { stdout: "", stderr: "" };
      }
      if (args.includes("list") && args.includes("keys")) {
        if (opts.listFails) throw new Error("permission denied");
        return { stdout: (opts.activeKeyIds ?? []).map((k) => `projects/${PROJECT}/serviceAccounts/${EMAIL}/keys/${k}`).join("\n"), stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  };
  return { keyDir, keyPath, calls, logs, deps };
}

const createdKey = (calls: string[][]) => calls.some((c) => c.includes("keys") && c.includes("create"));

describe("gsc-setup runAutomatedSetup", () => {
  it("creates the key dir 0700 and writes the key 0600 via an atomic rename", async () => {
    const h = harness();
    const path = await runAutomatedSetup(PROJECT, h.deps);
    expect(path).toBe(h.keyPath);
    expect(createdKey(h.calls)).toBe(true);
    // gcloud never writes straight to the final path
    const createCall = h.calls.find((c) => c.includes("keys") && c.includes("create"))!;
    expect(createCall).not.toContain(h.keyPath);
    if (process.platform !== "win32") expect(statSync(h.keyDir).mode & 0o777).toBe(0o700);
    if (process.platform !== "win32") expect(statSync(h.keyPath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(h.keyPath, "utf8")).private_key_id).toBe("new999");
    expect(readdirSync(h.keyDir)).toEqual(["gsc-key.json"]); // temp dir cleaned up
  });

  it("reuses a valid existing key for the same service account instead of minting another", async () => {
    const h = harness({ activeKeyIds: ["abc123", "old1"] });
    mkdirSync(h.keyDir, { recursive: true, mode: 0o755 });
    chmodSync(h.keyDir, 0o755);
    writeFileSync(h.keyPath, keyJson(), { mode: 0o644 });
    await runAutomatedSetup(PROJECT, h.deps);
    expect(createdKey(h.calls)).toBe(false);
    expect(JSON.parse(readFileSync(h.keyPath, "utf8")).private_key_id).toBe("abc123");
    if (process.platform !== "win32") expect(statSync(h.keyPath).mode & 0o777).toBe(0o600);
    if (process.platform !== "win32") expect(statSync(h.keyDir).mode & 0o777).toBe(0o700);
    expect(h.logs.join("\n")).toMatch(/Reusing existing key/);
  });

  it("replaces a key that was revoked server-side", async () => {
    const h = harness({ activeKeyIds: ["someotherkey"] });
    mkdirSync(h.keyDir, { recursive: true });
    writeFileSync(h.keyPath, keyJson());
    await runAutomatedSetup(PROJECT, h.deps);
    expect(createdKey(h.calls)).toBe(true);
    expect(JSON.parse(readFileSync(h.keyPath, "utf8")).private_key_id).toBe("new999");
  });

  it("replaces a malformed key or one for a different service account", async () => {
    for (const content of ["{not json", keyJson({ client_email: "other@x.iam.gserviceaccount.com" })]) {
      const h = harness({ activeKeyIds: ["abc123"] });
      mkdirSync(h.keyDir, { recursive: true });
      writeFileSync(h.keyPath, content);
      await runAutomatedSetup(PROJECT, h.deps);
      expect(createdKey(h.calls)).toBe(true);
    }
  });

  it("reuses the key when the server-side key list can't be read", async () => {
    const h = harness({ listFails: true });
    mkdirSync(h.keyDir, { recursive: true });
    writeFileSync(h.keyPath, keyJson());
    await runAutomatedSetup(PROJECT, h.deps);
    expect(createdKey(h.calls)).toBe(false);
  });

  it("prints how to find and delete stale keys, without deleting anything", async () => {
    const h = harness();
    await runAutomatedSetup(PROJECT, h.deps);
    const out = h.logs.join("\n");
    expect(out).toContain(`gcloud iam service-accounts keys list --iam-account=${EMAIL} --project=${PROJECT}`);
    expect(out).toContain("gcloud iam service-accounts keys delete");
    expect(out).toContain("new999");
    expect(h.calls.some((c) => c.includes("delete"))).toBe(false);
  });

  it("leaves no partial key behind when gcloud fails", async () => {
    const h = harness();
    h.deps.exec = async (_cmd, args) => {
      if (args.includes("keys") && args.includes("create")) throw Object.assign(new Error("boom"), { stderr: "quota exceeded" });
      return { stdout: "", stderr: "" };
    };
    await expect(runAutomatedSetup(PROJECT, h.deps)).rejects.toThrow(/quota exceeded/);
    expect(existsSync(h.keyPath)).toBe(false);
    expect(readdirSync(h.keyDir)).toEqual([]);
  });
});
