import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Ajv } from "ajv";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** Validator for schema/report.schema.json. Returns null when valid, else the errors as text. */
export function reportSchemaValidator(): (data: unknown) => string | null {
  const schema = JSON.parse(readFileSync(join(ROOT, "schema", "report.schema.json"), "utf8"));
  const ajv = new Ajv({ allErrors: true, strict: false });
  ajv.addFormat("date-time", ISO_DATE_TIME);
  const validate = ajv.compile(schema);
  return (data) => (validate(data) ? null : ajv.errorsText(validate.errors, { separator: "\n" }));
}
