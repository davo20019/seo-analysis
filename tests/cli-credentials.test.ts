import { describe, expect, it } from "vitest";

import { resolveGoogleCredentialOptions } from "../src/cli/credentials.js";

describe("resolveGoogleCredentialOptions precedence", () => {
  const inline = '{"type":"service_account"}';

  it("explicit --*-service-account-key-file beats every env var", () => {
    expect(
      resolveGoogleCredentialOptions("/flag.json", {
        GOOGLE_APPLICATION_CREDENTIALS_JSON: inline,
        GSC_SERVICE_ACCOUNT_KEY: inline,
        GOOGLE_APPLICATION_CREDENTIALS: "/env.json",
      }),
    ).toEqual({ keyFile: "/flag.json" });
  });

  it("GOOGLE_APPLICATION_CREDENTIALS file beats inline JSON env", () => {
    expect(
      resolveGoogleCredentialOptions(null, {
        GOOGLE_APPLICATION_CREDENTIALS_JSON: inline,
        GOOGLE_APPLICATION_CREDENTIALS: "/env.json",
      }),
    ).toEqual({ keyFile: "/env.json" });
  });

  it("falls back to inline JSON (GOOGLE_APPLICATION_CREDENTIALS_JSON, then GSC_SERVICE_ACCOUNT_KEY)", () => {
    expect(resolveGoogleCredentialOptions(null, { GSC_SERVICE_ACCOUNT_KEY: ` ${inline} ` })).toEqual({ key: inline });
    expect(
      resolveGoogleCredentialOptions(null, { GOOGLE_APPLICATION_CREDENTIALS_JSON: inline, GSC_SERVICE_ACCOUNT_KEY: "{}" }),
    ).toEqual({ key: inline });
  });

  it("returns {} when nothing is configured and ignores blank values", () => {
    expect(resolveGoogleCredentialOptions(null, {})).toEqual({});
    expect(resolveGoogleCredentialOptions("  ", { GOOGLE_APPLICATION_CREDENTIALS: " " })).toEqual({});
  });
});
