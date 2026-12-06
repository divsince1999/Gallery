import { createPublicKey, verify } from "node:crypto";
import { probeCutoffEpochSeconds, probePublicKeySpki } from "@/lib/release-probe-policy";
import type { DatabaseUrlReport, RuntimeProbeCategory } from "@/lib/release-runtime-probe";

export const runtime = "nodejs";
export const maxDuration = 15;

const probePath = "/api/internal/release-probe";
const projectId = "prj_mVuHDRpVSXBhkFLP6wcQxD3GQvpO";
const generatedHost = /^gallery-[a-z0-9]{9}-divyang-pipaliyas-projects\.vercel\.app$/;
const vercelDeploymentId = /^dpl_[a-zA-Z0-9]{12,64}$/;
const authLifetimeSeconds = 300;

function reply(status: number, evidence: object) {
  return Response.json(evidence, { status, headers: { "Cache-Control": "no-store" } });
}

function rejectAdmission(category: string) {
  if (Date.now() < probeCutoffEpochSeconds * 1000) {
    try {
      console.warn(`RELEASE_PROBE_${category}`);
    } catch {
      // Keep the denial unchanged if logging fails.
    }
  }
  return undefined;
}

function rejectRuntime(category: RuntimeProbeCategory, report?: DatabaseUrlReport) {
  const expired = Date.now() >= probeCutoffEpochSeconds * 1000;
  try {
    const reason = `RELEASE_PROBE_RUNTIME_${expired ? "CUTOFF_EXPIRED" : category}`;
    console.warn(!expired && report ? `${reason} ${JSON.stringify(report)}` : reason);
  }
  catch { /* Preserve the generic response when private logging is unavailable. */ }
  return reply(expired ? 404 : 503, { status: "unavailable" });
}

function authorize(request: Request) {
  const now = Math.floor(Date.now() / 1000);
  // Leave the entire permitted invocation duration inside the sealed window.
  if (now + maxDuration + 1 >= probeCutoffEpochSeconds) return rejectAdmission("WINDOW_BUDGET_REJECTED");
  if (request.method !== "POST") return rejectAdmission("METHOD_REJECTED");
  const { VERCEL, VERCEL_ENV, VERCEL_TARGET_ENV, VERCEL_REGION, VERCEL_PROJECT_ID, VERCEL_DEPLOYMENT_ID, VERCEL_URL } = process.env;
  if (VERCEL !== "1") return rejectAdmission(VERCEL === undefined ? "PLATFORM_MARKER_MISSING" : "PLATFORM_MARKER_MISMATCH");
  if (VERCEL_ENV !== "production") return rejectAdmission(VERCEL_ENV === undefined ? "ENVIRONMENT_MISSING" : "ENVIRONMENT_MISMATCH");
  if (VERCEL_TARGET_ENV !== "production") return rejectAdmission(VERCEL_TARGET_ENV === undefined ? "TARGET_MISSING" : "TARGET_MISMATCH");
  if (VERCEL_PROJECT_ID !== projectId) return rejectAdmission(VERCEL_PROJECT_ID === undefined ? "PROJECT_MISSING" : "PROJECT_MISMATCH");
  if (VERCEL_REGION !== "iad1") return rejectAdmission(VERCEL_REGION === undefined ? "REGION_MISSING" : "REGION_MISMATCH");
  if (!VERCEL_DEPLOYMENT_ID) return rejectAdmission("DEPLOYMENT_ID_MISSING");
  if (!vercelDeploymentId.test(VERCEL_DEPLOYMENT_ID)) return rejectAdmission("DEPLOYMENT_ID_FORMAT_INVALID");
  if (!VERCEL_URL) return rejectAdmission("DEPLOYMENT_HOST_MISSING");
  if (!generatedHost.test(VERCEL_URL)) return rejectAdmission("DEPLOYMENT_HOST_FORMAT_INVALID");
  const requestHost = request.headers.get("host");
  if (requestHost === null) return rejectAdmission("HOST_MISSING");
  if (requestHost !== VERCEL_URL) return rejectAdmission("HOST_MISMATCH");

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return rejectAdmission("REQUEST_URL_INVALID");
  }
  if (url.origin !== `https://${VERCEL_URL}`) return rejectAdmission("ORIGIN_MISMATCH");
  if (url.pathname !== probePath || url.search || url.hash) return rejectAdmission("PATH_OR_URL_COMPONENT_REJECTED");
  const authorization = request.headers.get("authorization");
  if (authorization === null) return rejectAdmission("AUTHORIZATION_MISSING");
  const token = /^Bearer (v1\.([A-Za-z0-9_-]{1,768}))\.([A-Za-z0-9_-]{86})$/.exec(authorization);
  if (!token) return rejectAdmission("AUTHORIZATION_FORMAT_INVALID");

  const encodedPayload = Buffer.from(token[2], "base64url");
  const signature = Buffer.from(token[3], "base64url");
  if (encodedPayload.toString("base64url") !== token[2] || signature.toString("base64url") !== token[3]) return rejectAdmission("TOKEN_ENCODING_INVALID");
  const publicKey = createPublicKey({ key: Buffer.from(probePublicKeySpki, "base64"), format: "der", type: "spki" });
  if (publicKey.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(token[1]), publicKey, signature)) return rejectAdmission("SIGNATURE_INVALID");

  let claims: unknown;
  try {
    claims = JSON.parse(encodedPayload.toString("utf8"));
  } catch {
    return rejectAdmission("CLAIM_JSON_INVALID");
  }
  if (!Array.isArray(claims) || claims.length !== 5) return rejectAdmission("CLAIM_SHAPE_INVALID");
  const [audience, deploymentId, hostname, issuedAt, expiresAt] = claims;
  if (audience !== "gallery:release-probe:v1") return rejectAdmission("CLAIM_AUDIENCE_MISMATCH");
  if (deploymentId !== VERCEL_DEPLOYMENT_ID) return rejectAdmission("CLAIM_DEPLOYMENT_ID_MISMATCH");
  if (hostname !== VERCEL_URL) return rejectAdmission("CLAIM_HOST_MISMATCH");
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || issuedAt <= 0 || issuedAt > now ||
      expiresAt <= now || expiresAt <= issuedAt || expiresAt - issuedAt > authLifetimeSeconds ||
      expiresAt > probeCutoffEpochSeconds) return rejectAdmission("TIME_REJECTED");

  return { deploymentId: VERCEL_DEPLOYMENT_ID, target: VERCEL_TARGET_ENV, region: VERCEL_REGION };
}

export async function POST(request: Request) {
  let deployment;
  try {
    deployment = authorize(request);
  } catch {
    rejectAdmission("ADMISSION_EXCEPTION");
    return reply(404, { status: "unavailable" });
  }
  if (!deployment) return reply(404, { status: "unavailable" });

  let probe;
  try { probe = await import("@/lib/release-runtime-probe"); }
  catch { return rejectRuntime("MODULE_IMPORT_FAILED"); }
  try {
    const evidence = await probe.runReleaseProbe();
    if (Date.now() >= probeCutoffEpochSeconds * 1000) return rejectRuntime("CUTOFF_EXPIRED");
    return reply(200, { status: "ok", ...deployment, ...evidence });
  } catch (error) {
    const { category, urlReport } = probe.runtimeProbeFailure(error);
    return rejectRuntime(category, urlReport);
  }
}
