import { configDir } from "./config-dir.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import { GoogleServiceAccountAuth } from "./enrichment/google-auth.js";

const execFileAsync = promisify(execFile);

const SA_NAME = "seo-audit-bot";
const SA_DISPLAY = "SEO Audit Bot";
const KEY_DIR = configDir();
const KEY_PATH = resolve(KEY_DIR, "gsc-key.json");
const GSC_USERS_URL = "https://search.google.com/search-console/users";
const SA_CONSOLE_URL = "https://console.cloud.google.com/iam-admin/serviceaccounts";
const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

interface GcloudInfo {
  available: boolean;
  account: string | null;
  project: string | null;
}

export async function runGscSetup(targetUrl?: string): Promise<void> {
  console.log("=== Google Search Console setup ===");
  console.log("");
  console.log("This wizard creates a service account and points it at your GSC property.");
  console.log("Setup is one-time; subsequent runs of `seo-audit --gsc` will be silent.");
  console.log("");

  const gcloud = await detectGcloud();
  let keyPath: string;

  if (gcloud.available && gcloud.project) {
    console.log(`✓ Detected gcloud (account: ${gcloud.account ?? "unknown"}, project: ${gcloud.project})`);
    console.log("");
    const confirmed = await prompt(`Create service account "${SA_NAME}" in project "${gcloud.project}"? [Y/n] `);
    if (!isYes(confirmed)) {
      printManualInstructions();
      return;
    }
    try {
      keyPath = await runAutomatedSetup(gcloud.project);
    } catch (err) {
      console.error("");
      console.error(`Automated setup failed: ${(err as Error).message}`);
      console.error("Falling back to manual instructions.");
      console.error("");
      printManualInstructions();
      return;
    }
  } else {
    if (!gcloud.available) {
      console.log("gcloud CLI not found. Falling back to manual setup.");
    } else {
      console.log("gcloud is installed but no project is selected (`gcloud config set project ...`).");
      console.log("Falling back to manual setup.");
    }
    console.log("");
    printManualInstructions();
    return;
  }

  const email = await readClientEmail(keyPath);
  console.log("");
  console.log("=== Final step: grant the service account access in Search Console ===");
  console.log("");
  console.log(`Email: ${email}`);
  if (targetUrl) {
    console.log(`Property to grant on: ${targetUrl}`);
  }
  console.log(`Open: ${GSC_USERS_URL}`);
  console.log("");
  console.log("Steps:");
  console.log("  1. Open the URL above in your browser.");
  console.log("  2. Select the GSC property you want to audit.");
  console.log("  3. Click \"Add user\", paste the email above, choose \"Restricted\" permission, save.");
  console.log("");
  await prompt("Press Enter when you have granted access… ");

  console.log("");
  process.stdout.write("Verifying credentials… ");
  try {
    const auth = new GoogleServiceAccountAuth({ filePath: keyPath });
    await auth.getAccessToken([GSC_SCOPE]);
    console.log("✓");
  } catch (err) {
    console.log("✗");
    console.error(`  Could not exchange the service-account key for an access token: ${(err as Error).message}`);
    console.error("  Re-run `seo-audit --gsc-setup` if the key was malformed, or contact support.");
    return;
  }

  console.log("");
  console.log("Setup complete. Run an audit:");
  console.log(`  GOOGLE_APPLICATION_CREDENTIALS=${keyPath} seo-audit ${targetUrl ?? "https://your-site.com"} --gsc`);
  console.log("");
  console.log("Tip: add this to your shell profile so the env var is set automatically:");
  console.log(`  export GOOGLE_APPLICATION_CREDENTIALS=${keyPath}`);
}

async function detectGcloud(): Promise<GcloudInfo> {
  try {
    await execFileAsync("gcloud", ["--version"]);
  } catch {
    return { available: false, account: null, project: null };
  }
  let account: string | null = null;
  let project: string | null = null;
  try {
    const { stdout } = await execFileAsync("gcloud", ["config", "get-value", "account"]);
    account = stdout.trim() || null;
  } catch {
    account = null;
  }
  try {
    const { stdout } = await execFileAsync("gcloud", ["config", "get-value", "project"]);
    project = stdout.trim() || null;
    if (project === "(unset)") project = null;
  } catch {
    project = null;
  }
  return { available: true, account, project };
}

export interface SetupDeps {
  exec: (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  keyDir: string;
  keyPath: string;
  log: (line: string) => void;
}

function defaultDeps(): SetupDeps {
  return {
    exec: async (cmd, args) => {
      const { stdout, stderr } = await execFileAsync(cmd, args);
      return { stdout: String(stdout), stderr: String(stderr) };
    },
    keyDir: KEY_DIR,
    keyPath: KEY_PATH,
    log: (line) => console.log(line),
  };
}

function errText(err: unknown): string {
  return ((err as { stderr?: string }).stderr || (err as Error).message || String(err)).trim();
}

interface LocalKey {
  privateKeyId: string;
}

/** A local key is reusable when it's a well-formed key for this exact service account. */
async function readReusableKey(keyPath: string, email: string): Promise<LocalKey | null> {
  try {
    const parsed = JSON.parse(await readFile(keyPath, "utf8")) as Record<string, unknown>;
    if (
      parsed.type === "service_account" &&
      parsed.client_email === email &&
      typeof parsed.private_key_id === "string" &&
      typeof parsed.private_key === "string" &&
      parsed.private_key.includes("PRIVATE KEY")
    ) {
      return { privateKeyId: parsed.private_key_id };
    }
  } catch {
    // missing or malformed: not reusable
  }
  return null;
}

/** Returns the active user-managed key ids, or null if gcloud couldn't list them. */
async function listActiveKeyIds(deps: SetupDeps, email: string, project: string): Promise<Set<string> | null> {
  try {
    const { stdout } = await deps.exec("gcloud", [
      "iam", "service-accounts", "keys", "list",
      `--iam-account=${email}`, `--project=${project}`, "--managed-by=user", "--format=value(name)",
    ]);
    const ids = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.slice(l.lastIndexOf("/") + 1));
    return new Set(ids);
  } catch {
    return null;
  }
}

export async function runAutomatedSetup(project: string, deps: SetupDeps = defaultDeps()): Promise<string> {
  const fullEmail = `${SA_NAME}@${project}.iam.gserviceaccount.com`;

  deps.log(`Creating service account ${SA_NAME}…`);
  try {
    await deps.exec("gcloud", [
      "iam",
      "service-accounts",
      "create",
      SA_NAME,
      `--display-name=${SA_DISPLAY}`,
      `--project=${project}`,
    ]);
    deps.log("  ✓ created");
  } catch (err) {
    const message = errText(err);
    if (/already exists/i.test(message)) {
      deps.log("  (already exists, reusing)");
    } else {
      throw new Error(`gcloud iam service-accounts create failed: ${message}`);
    }
  }

  // Private directory for the key: 0700 even if it already existed with wider perms.
  await mkdir(deps.keyDir, { recursive: true, mode: 0o700 });
  await chmod(deps.keyDir, 0o700);

  // Every `keys create` mints a new key (10 per account max, none ever revoked), so
  // reuse the local key when it is still valid.
  let keyId: string | null = null;
  const existing = await readReusableKey(deps.keyPath, fullEmail);
  if (existing !== null) {
    const active = await listActiveKeyIds(deps, fullEmail, project);
    if (active === null || active.has(existing.privateKeyId)) {
      await chmod(deps.keyPath, 0o600);
      deps.log(`Reusing existing key ${existing.privateKeyId} at ${deps.keyPath}`);
      keyId = existing.privateKeyId;
    } else {
      deps.log(`Existing key ${existing.privateKeyId} is no longer active; creating a new one.`);
    }
  }

  if (keyId === null) {
    deps.log(`Downloading key to ${deps.keyPath}…`);
    // gcloud writes into a fresh 0700 temp dir next to the target; the file is
    // locked down to 0600 there and then atomically renamed into place, so the
    // key is never readable by others and never half-written at the final path.
    const tmpDir = await mkdtemp(join(deps.keyDir, ".key-"));
    const tmpKey = join(tmpDir, "key.json");
    try {
      try {
        await deps.exec("gcloud", [
          "iam",
          "service-accounts",
          "keys",
          "create",
          tmpKey,
          `--iam-account=${fullEmail}`,
          `--project=${project}`,
        ]);
      } catch (err) {
        throw new Error(`gcloud iam service-accounts keys create failed: ${errText(err)}`);
      }
      await chmod(tmpKey, 0o600);
      await rename(tmpKey, deps.keyPath);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
    keyId = (await readReusableKey(deps.keyPath, fullEmail))?.privateKeyId ?? "(unknown)";
    deps.log(`  ✓ key ${keyId}`);
  }

  deps.log("");
  deps.log("Older runs may have left unused keys on this service account (max 10 per account).");
  deps.log("List them:");
  deps.log(`  gcloud iam service-accounts keys list --iam-account=${fullEmail} --project=${project} --managed-by=user`);
  deps.log(`Delete any key other than the current one (${keyId}):`);
  deps.log(`  gcloud iam service-accounts keys delete KEY_ID --iam-account=${fullEmail} --project=${project}`);
  return deps.keyPath;
}

function printManualInstructions(): void {
  console.log("Manual setup (≈5 minutes):");
  console.log("");
  console.log(`  1. Open ${SA_CONSOLE_URL}`);
  console.log("  2. Select (or create) a Google Cloud project.");
  console.log("  3. Click \"Create service account\".");
  console.log(`     - Name: "${SA_DISPLAY}"`);
  console.log(`     - ID:   "${SA_NAME}"`);
  console.log("  4. Skip the \"Grant access\" step (no GCP roles needed).");
  console.log("  5. Open the new service account → \"Keys\" tab → \"Add key\" → \"JSON\".");
  console.log(`  6. Save the downloaded JSON to ${KEY_PATH}`);
  if (process.platform === "win32") {
    console.log(`     (PowerShell: New-Item -ItemType Directory -Force "${KEY_DIR}"; Move-Item $HOME\\Downloads\\*.json "${KEY_PATH}")`);
    console.log("  7. Keep the key private: it sits in your user profile, readable only by your account by default.");
  } else {
    console.log(`     (mkdir -p -m 700 "${KEY_DIR}" && mv ~/Downloads/*.json "${KEY_PATH}")`);
    console.log(`  7. chmod 700 "${KEY_DIR}" && chmod 600 "${KEY_PATH}"`);
  }
  console.log("");
  console.log("Then grant the service-account email Restricted access in Search Console:");
  console.log(`  ${GSC_USERS_URL}`);
  console.log("");
  console.log("Finally:");
  console.log(
    process.platform === "win32"
      ? `  $env:GOOGLE_APPLICATION_CREDENTIALS = "${KEY_PATH}"`
      : `  export GOOGLE_APPLICATION_CREDENTIALS="${KEY_PATH}"`,
  );
  console.log("  seo-audit https://your-site.com --gsc");
}

async function readClientEmail(keyPath: string): Promise<string> {
  try {
    const raw = await readFile(keyPath, "utf8");
    const parsed = JSON.parse(raw) as { client_email?: string };
    if (!parsed.client_email) {
      throw new Error("Key file is missing client_email");
    }
    return parsed.client_email;
  } catch (err) {
    throw new Error(`Could not read service-account email from ${keyPath}: ${(err as Error).message}`);
  }
}

async function prompt(message: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(message);
  } finally {
    rl.close();
  }
}

function isYes(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return trimmed === "" || trimmed === "y" || trimmed === "yes";
}

// Used in tests; not strictly necessary at runtime.
export const _internal = {
  KEY_PATH,
  SA_NAME,
  detectGcloud,
  readClientEmail,
  printManualInstructions,
  ensureDir: () => mkdir(KEY_DIR, { recursive: true, mode: 0o700 }),
};
