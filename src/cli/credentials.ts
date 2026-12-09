export interface GoogleCredentialChoice {
  key?: string;
  keyFile?: string;
}

function nonBlank(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Pick service-account credentials for GSC / GA4. First match wins:
 *   1. the explicit --gsc-/--ga4-service-account-key-file flag
 *   2. GOOGLE_APPLICATION_CREDENTIALS (path to a JSON key file)
 *   3. GOOGLE_APPLICATION_CREDENTIALS_JSON, then GSC_SERVICE_ACCOUNT_KEY (inline JSON)
 */
export function resolveGoogleCredentialOptions(
  cliFilePath: string | null,
  env: Record<string, string | undefined> = process.env,
): GoogleCredentialChoice {
  const flagFile = nonBlank(cliFilePath);
  if (flagFile) return { keyFile: flagFile };

  const envFile = nonBlank(env.GOOGLE_APPLICATION_CREDENTIALS);
  if (envFile) return { keyFile: envFile };

  const inline = nonBlank(env.GOOGLE_APPLICATION_CREDENTIALS_JSON) ?? nonBlank(env.GSC_SERVICE_ACCOUNT_KEY);
  if (inline) return { key: inline };

  return {};
}

export function mapToGscCreds(creds: GoogleCredentialChoice): {
  gscServiceAccountKey?: string;
  gscServiceAccountKeyFile?: string;
} {
  return {
    ...(creds.key !== undefined ? { gscServiceAccountKey: creds.key } : {}),
    ...(creds.keyFile !== undefined ? { gscServiceAccountKeyFile: creds.keyFile } : {}),
  };
}

export function mapToGa4Creds(creds: GoogleCredentialChoice): {
  ga4ServiceAccountKey?: string;
  ga4ServiceAccountKeyFile?: string;
} {
  return {
    ...(creds.key !== undefined ? { ga4ServiceAccountKey: creds.key } : {}),
    ...(creds.keyFile !== undefined ? { ga4ServiceAccountKeyFile: creds.keyFile } : {}),
  };
}
