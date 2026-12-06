import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { probeCutoffEpochSeconds } from "./release-probe-policy";
import { certificatePath, productionDatabaseConfiguration, ProductionDatabaseConfigurationError } from "./production-database";
import type { DatabaseUrlReport } from "./production-database";

export type { DatabaseUrlReport } from "./production-database";

const sharpVersion = "0.35.6";
const jpeg = "/9j/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJoB8W//2Q==";
export type RuntimeProbeCategory = "MODULE_IMPORT_FAILED" | "DATABASE_URL_INVALID" |
  "CERTIFICATE_RESOLUTION_FAILED" | "CERTIFICATE_DIGEST_MISMATCH" | "SHARP_INITIALIZATION_FAILED" |
  "NATIVE_BINDING_VERIFICATION_FAILED" | "IMAGE_CONVERSION_FAILED" | "PRISMA_INITIALIZATION_FAILED" |
  "DATABASE_CONNECTION_OR_TRANSACTION_FAILED" | "DATABASE_READ_ONLY_OR_ISOLATION_FAILED" |
  "CUTOFF_EXPIRED" | "UNEXPECTED_FAILURE";

class RuntimeProbeFailure extends Error {
  constructor(readonly category: RuntimeProbeCategory, readonly urlReport?: DatabaseUrlReport) { super(category); }
}

export function runtimeProbeFailure(error: unknown): { category: RuntimeProbeCategory; urlReport?: DatabaseUrlReport } {
  return error instanceof RuntimeProbeFailure ? { category: error.category, urlReport: error.urlReport }
    : { category: "UNEXPECTED_FAILURE" };
}

async function checked<T>(category: RuntimeProbeCategory, run: () => T | Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof RuntimeProbeFailure) throw error;
    throw new RuntimeProbeFailure(category);
  }
}

function requireOpenWindow() {
  if (Date.now() >= probeCutoffEpochSeconds * 1000) throw new RuntimeProbeFailure("CUTOFF_EXPIRED");
}

function logUrlReport(kind: "BINDING" | "VALID", report: DatabaseUrlReport) {
  try { console.info(`RELEASE_PROBE_RUNTIME_DATABASE_URL_${kind} ${JSON.stringify(report)}`); }
  catch { /* A private logging failure must not change the probe result. */ }
}

function validateDatabaseConfiguration() {
  try {
    const configuration = productionDatabaseConfiguration(requireOpenWindow);
    if (!configuration) throw new RuntimeProbeFailure("DATABASE_URL_INVALID");
    logUrlReport("BINDING", configuration.binding);
    logUrlReport("VALID", configuration.effective);
    return configuration.certificateSha256;
  } catch (error) {
    if (!(error instanceof ProductionDatabaseConfigurationError)) throw error;
    if (error.binding && error.effective) {
      logUrlReport("BINDING", error.binding);
      if (error.category !== "DATABASE_URL_INVALID") logUrlReport("VALID", error.effective);
    }
    if (error.category === "DATABASE_URL_INVALID" || error.category === "DATABASE_RUNTIME_CONTEXT_INVALID") {
      throw new RuntimeProbeFailure("DATABASE_URL_INVALID", error.effective ?? error.binding);
    }
    throw new RuntimeProbeFailure(error.category);
  }
}

async function validateNativeWebP() {
  const sharp = await checked("SHARP_INITIALIZATION_FAILED", async () => (await import("sharp")).default);
  await checked("NATIVE_BINDING_VERIFICATION_FAILED", () => {
    const localRequire = createRequire(join(process.cwd(), "package.json"));
    const expectedBinding = `sharp-${process.platform}-${process.arch}-${sharpVersion}.node`;
    const nativeBinding = Object.values(localRequire.cache).some((entry) => entry?.loaded &&
      typeof entry.filename === "string" && basename(entry.filename) === expectedBinding &&
      typeof entry.exports?.pipeline === "function");
    if (sharp.versions.sharp !== sharpVersion || !nativeBinding) {
      throw new RuntimeProbeFailure("NATIVE_BINDING_VERIFICATION_FAILED");
    }
  });
  requireOpenWindow();
  const { data, info } = await checked("IMAGE_CONVERSION_FAILED", () =>
    sharp(Buffer.from(jpeg, "base64"), { limitInputPixels: 4 }).webp().toBuffer({ resolveWithObject: true }));
  if (info.format !== "webp" || info.width !== 2 || info.height !== 2 ||
      data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 12) !== "WEBP") {
    throw new RuntimeProbeFailure("IMAGE_CONVERSION_FAILED");
  }
}

async function validateDatabase() {
  requireOpenWindow();
  const prisma = await checked("PRISMA_INITIALIZATION_FAILED", async () => (await import("./db")).prisma);
  requireOpenWindow();
  return checked("DATABASE_CONNECTION_OR_TRANSACTION_FAILED", () => prisma.$transaction(async (tx) => {
    requireOpenWindow();
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    requireOpenWindow();
    const [probe] = await tx.$queryRaw<{ probe: number }[]>`SELECT 1 AS probe`;
    requireOpenWindow();
    const [mode] = await tx.$queryRaw<{ transaction_read_only: string }[]>`SHOW transaction_read_only`;
    requireOpenWindow();
    const [isolation] = await tx.$queryRaw<{ transaction_isolation: string }[]>`SHOW transaction_isolation`;
    if (probe?.probe !== 1) throw new RuntimeProbeFailure("DATABASE_CONNECTION_OR_TRANSACTION_FAILED");
    if (mode?.transaction_read_only !== "on" || isolation?.transaction_isolation !== "read committed") {
      throw new RuntimeProbeFailure("DATABASE_READ_ONLY_OR_ISOLATION_FAILED");
    }
    return isolation.transaction_isolation;
  }, { maxWait: 2_000, timeout: 8_000 }));
}

export async function runReleaseProbe() {
  requireOpenWindow();
  const fingerprint = validateDatabaseConfiguration();
  requireOpenWindow();
  await validateNativeWebP();
  const transactionIsolation = await validateDatabase();
  requireOpenWindow();
  return { certificatePath, certificateSha256: fingerprint, strictTls: true, databaseConnected: true,
    transactionIsolation, sharpVersion, nativeWebp: true };
}
