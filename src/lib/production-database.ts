import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

if (typeof window !== "undefined") throw new Error("PRODUCTION_DATABASE_SERVER_ONLY");

const certificateName = "prod-ca-2021.crt";
export const certificatePath = `prisma/${certificateName}`;
const certificateSha256 = "700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7";

const tlsOptions = { sslmode: "require", sslaccept: "strict", sslcert: certificateName } as const;
const numericOptions = new Set([
  "connection_limit", "pool_timeout", "connect_timeout", "socket_timeout", "statement_cache_size",
]);
const optionNames = new Set([...Object.keys(tlsOptions), ...numericOptions, "schema", "pgbouncer"]);

function isAllowedOption(name: string, value: string) {
  if (!optionNames.has(name)) return false;
  if (numericOptions.has(name)) {
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) &&
      (name !== "connection_limit" || Number(value) > 0);
  }
  if (name === "pgbouncer") return value === "true" || value === "false";
  return true;
}

function inspectDatabaseUrl(raw: string | undefined) {
  // WHATWG URL tolerates some malformed input that the Prisma engine may interpret differently.
  let url: URL | undefined;
  if (raw && !/[\u0000-\u0020\u007f\\]|%(?![\da-f]{2})/i.test(raw)) {
    try {
      url = new URL(raw);
      decodeURIComponent(url.username);
      if (decodeURIComponent(url.password).includes("\0")) url = undefined;
    } catch {
      url = undefined;
    }
  }
  const options = url?.searchParams;
  const keys = options && [...options.keys()];
  return {
    url,
    identity: {
      bindingPresent: Boolean(raw),
      validUrl: raw ? Boolean(url) : undefined,
      protocol: url && (url.protocol === "postgresql:" || url.protocol === "postgres:"),
      poolerHostname: url && url.hostname === "aws-0-ap-northeast-1.pooler.supabase.com",
      poolerPort: url && url.port === "6543",
      databasePath: url && url.pathname === "/postgres",
      usernameMatches: url && decodeURIComponent(url.username) === "postgres.hzwyxlkkjnchptsmuzmw",
      passwordPresent: url && Boolean(url.password),
      noFragment: url && !raw?.includes("#"),
      uniqueOptions: keys && new Set(keys).size === keys.length,
      allowedOptions: options && [...options].every(([name, value]) => isAllowedOption(name, value)),
      schema: options && (!options.has("schema") || options.get("schema") === "public"),
    },
    tls: {
      tlsRequired: options && options.get("sslmode") === tlsOptions.sslmode,
      strictTls: options && options.get("sslaccept") === tlsOptions.sslaccept,
      certificateName: options && options.get("sslcert") === tlsOptions.sslcert,
    },
  };
}

type UrlInspection = ReturnType<typeof inspectDatabaseUrl>;
type PredicateStatus = "MATCH" | "MISMATCH" | "UNVERIFIED";
export type DatabaseUrlReport = Record<keyof UrlInspection["identity"] | keyof UrlInspection["tls"], PredicateStatus>;

function reportUrl({ identity, tls }: UrlInspection) {
  return Object.fromEntries(Object.entries({ ...identity, ...tls }).map(([name, result]) =>
    [name, result === undefined ? "UNVERIFIED" : result ? "MATCH" : "MISMATCH"])) as DatabaseUrlReport;
}

type DatabaseConfigurationFailure = "DATABASE_URL_INVALID" | "CERTIFICATE_RESOLUTION_FAILED" |
  "CERTIFICATE_DIGEST_MISMATCH" | "DATABASE_RUNTIME_CONTEXT_INVALID";

export class ProductionDatabaseConfigurationError extends Error {
  constructor(readonly category: DatabaseConfigurationFailure, readonly binding?: DatabaseUrlReport,
    readonly effective?: DatabaseUrlReport) {
    super(category);
  }
}

function pinCertificate(binding: DatabaseUrlReport, effective: DatabaseUrlReport, checkWindow: () => void) {
  let bytes: Buffer;
  try {
    const root = realpathSync(process.cwd());
    checkWindow();
    const expected = join(root, certificatePath);
    const resolved = realpathSync(expected);
    checkWindow();
    if (resolved !== expected) throw new ProductionDatabaseConfigurationError("CERTIFICATE_RESOLUTION_FAILED", binding, effective);
    bytes = readFileSync(resolved);
  } catch (error) {
    if (error instanceof ProductionDatabaseConfigurationError) throw error;
    // Let the probe apply its cutoff category if the window closed during filesystem work.
    checkWindow();
    throw new ProductionDatabaseConfigurationError("CERTIFICATE_RESOLUTION_FAILED", binding, effective);
  }
  checkWindow();
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  if (fingerprint !== certificateSha256) {
    throw new ProductionDatabaseConfigurationError("CERTIFICATE_DIGEST_MISMATCH", binding, effective);
  }
  return fingerprint;
}

function loadConfiguration(raw: string | undefined, checkWindow: () => void) {
  const original = inspectDatabaseUrl(raw);
  const binding = reportUrl(original);
  if (!original.url || !Object.values(original.identity).every(Boolean)) {
    throw new ProductionDatabaseConfigurationError("DATABASE_URL_INVALID", binding);
  }

  for (const [name, value] of Object.entries(tlsOptions)) {
    if (original.url.searchParams.get(name) !== value) original.url.searchParams.set(name, value);
  }
  const datasourceUrl = original.url.href;
  const checks = inspectDatabaseUrl(datasourceUrl);
  const effective = reportUrl(checks);
  if (!Object.values(effective).every((status) => status === "MATCH")) {
    throw new ProductionDatabaseConfigurationError("DATABASE_URL_INVALID", binding, effective);
  }

  return { datasourceUrl, binding, effective, certificateSha256: pinCertificate(binding, effective, checkWindow) };
}

let configuration: ReturnType<typeof loadConfiguration> | undefined;

// The singleton and the authenticated probe share the exact validated runtime snapshot.
export function productionDatabaseConfiguration(checkWindow: () => void = () => {}) {
  const env = process.env;
  if (env.NEXT_PHASE === "phase-production-build" && !env.VERCEL_REGION) return undefined;
  if (env.VERCEL_ENV !== "production" && env.VERCEL_TARGET_ENV !== "production") {
    const hosted = env.VERCEL === "1" || env.VERCEL_REGION || env.VERCEL_DEPLOYMENT_ID;
    if (hosted && (!env.VERCEL_ENV || !env.VERCEL_TARGET_ENV)) {
      throw new ProductionDatabaseConfigurationError("DATABASE_RUNTIME_CONTEXT_INVALID");
    }
    return undefined;
  }
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "production" || env.VERCEL_TARGET_ENV !== "production" || !env.VERCEL_REGION) {
    throw new ProductionDatabaseConfigurationError("DATABASE_RUNTIME_CONTEXT_INVALID");
  }
  configuration ??= loadConfiguration(env.DATABASE_URL, checkWindow);
  return configuration;
}
