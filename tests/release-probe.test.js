/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const nodeModule = require("node:module");
const path = require("node:path");
const test = require("node:test");
const { PrismaClient } = require("@prisma/client");
const { harness } = require("./helpers/processing-loader.cjs");

const routePath = "src/app/api/internal/release-probe/route.ts";
const root = path.resolve(__dirname, "..");
const relativeCa = "prisma/prod-ca-2021.crt";
const cert = fs.readFileSync(path.join(root, relativeCa));
const sha256 = "700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7";
const now = 1_900_000_000;
const cutoff = now + 600;
const deploymentId = "dpl_ExampleStagedCandidate1234";
const host = "gallery-abc123xyz-divyang-pipaliyas-projects.vercel.app";
const basePath = "/api/internal/release-probe";
const dbHost = "aws-0-ap-northeast-1.pooler.supabase.com";
const connection = `postgresql://postgres.hzwyxlkkjnchptsmuzmw:synthetic-secret@${dbHost}:6543/postgres?sslmode=require&sslaccept=strict&sslcert=prod-ca-2021.crt`;
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const otherKey = crypto.generateKeyPairSync("ed25519").privateKey;
const key = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const unavailable = { status: "unavailable" };
const success = { status: "ok", deploymentId, target: "production", region: "iad1", certificatePath: relativeCa,
  certificateSha256: sha256, strictTls: true, databaseConnected: true, transactionIsolation: "read committed",
  sharpVersion: "0.35.6", nativeWebp: true };
const predicateNames = ["bindingPresent", "validUrl", "protocol", "poolerHostname", "poolerPort", "databasePath",
  "usernameMatches", "passwordPresent", "noFragment", "uniqueOptions", "allowedOptions", "schema", "tlsRequired",
  "strictTls", "certificateName"];
const predicateStatuses = (defaultStatus, overrides = {}) => ({ ...Object.fromEntries(predicateNames.map((name) => [name, defaultStatus])), ...overrides });
const successUrlLogs = (binding = predicateStatuses("MATCH")) => [
  [`RELEASE_PROBE_RUNTIME_DATABASE_URL_BINDING ${JSON.stringify(binding)}`],
  [`RELEASE_PROBE_RUNTIME_DATABASE_URL_VALID ${JSON.stringify(predicateStatuses("MATCH"))}`],
];
const passedUrlLog = successUrlLogs();

function authorization({ signingKey = privateKey, payload = ["gallery:release-probe:v1", deploymentId, host, now, now + 120],
  rawPayload = JSON.stringify(payload) } = {}) {
  const signed = `v1.${Buffer.from(rawPayload).toString("base64url")}`;
  return `Bearer ${signed}.${crypto.sign(null, Buffer.from(signed), signingKey).toString("base64url")}`;
}

function request({ requestHost = host, headerHost = requestHost, requestPath = basePath, protocol = "https",
  method = "POST", auth = authorization(), extraHeaders = {} } = {}) {
  const headers = { host: headerHost, ...extraHeaders };
  if (auth !== null) headers.authorization = auth;
  return new Request(`${protocol}://${requestHost}${requestPath}`, { method, headers });
}

function fixture(options = {}) {
  const work = [];
  const logs = [];
  const constructors = [];
  let time = options.time ?? now;
  const env = { VERCEL: "1", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production", VERCEL_REGION: "iad1",
    VERCEL_PROJECT_ID: "prj_mVuHDRpVSXBhkFLP6wcQxD3GQvpO", VERCEL_DEPLOYMENT_ID: deploymentId,
    VERCEL_URL: host, DATABASE_URL: connection, ...options.env };
  const tx = {
    async $executeRaw(strings) {
      work.push(strings.join("?"));
      assert.equal(strings.join("?"), "SET TRANSACTION READ ONLY");
      return 0;
    },
    async $queryRaw(strings) {
      const sql = strings.join("?");
      work.push(sql);
      if (sql === "SELECT 1 AS probe") return [{ probe: options.dbSelect ?? 1 }];
      if (sql === "SHOW transaction_read_only") return [{ transaction_read_only: options.readOnly ?? "on" }];
      if (sql === "SHOW transaction_isolation") return [{ transaction_isolation: options.isolation ?? "read committed" }];
      assert.fail("Unexpected SQL");
    },
  };
  const sharpMock = Object.assign((bytes, limits) => {
    work.push("webp");
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.equal(limits.limitInputPixels, 4);
    return { webp: () => ({ async toBuffer() {
      if (options.failWebp) throw Error("synthetic-credential secret-image-input");
      return { data: Buffer.from("RIFF0000WEBPdata"), info: { format: options.format ?? "webp", width: 2, height: 2 } };
    } }) };
  }, { versions: { sharp: "0.35.6" } });
  const moduleMock = { createRequire: () => ({ cache: options.noNative ? {} : {
    ...(options.filenameLess ? { interop: { loaded: true, exports: {} } } : {}),
    native: { loaded: true, filename: path.join(root, `sharp-${process.platform}-${process.arch}-0.35.6.node`),
      exports: { pipeline() {} } },
  } }) };
  function diagnosticClient() {
    work.push("load-prisma");
    if (options.failPrisma) throw Error(`private-${connection}`);
    return { async $transaction(run, config) {
      work.push("transaction");
      assert.equal(config.maxWait, 2000);
      assert.equal(config.timeout, 8000);
      assert.equal(config.isolationLevel, undefined);
      if (options.failDatabase) throw Error(`private-${connection}`);
      return run(tx);
    } };
  }
  const h = harness({
    ...(options.failProbeImport ? { "src/lib/release-runtime-probe.ts": {
      get __esModule() { throw Error("private-probe-import-location"); },
    } } : {}),
    "src/lib/release-probe-policy.ts": { probePublicKeySpki: options.key ?? key, probeCutoffEpochSeconds: cutoff },
    "node:path": path,
    "node:module": options.realSharp ? nodeModule : moduleMock,
    "node:fs": {
      realpathSync(filename) {
        work.push(filename === root ? "cwd" : "cert-path");
        if (options.missingCert && filename !== root) throw Error("ENOENT C:\\private\\location");
        if (options.redirectCert && filename !== root) return path.join(root, "different.crt");
        if (options.expireAtCertificate && filename !== root) time = cutoff;
        return filename;
      },
      readFileSync(filename) {
        work.push("cert-bytes");
        assert.equal(filename, path.join(root, relativeCa));
        return options.wrongCert ? Buffer.from("wrong certificate") : cert;
      },
    },
    "@prisma/client": { PrismaClient: class {
      constructor(...args) {
        constructors.push(args);
        if (options.failConstructor) throw Error(`private-${connection}`);
        if (options.nativeConstructor) return new PrismaClient(...args);
      }
      $extends() { return diagnosticClient(); }
    } },
    "src/lib/db.ts": options.realSingleton ? undefined : { get prisma() { return diagnosticClient(); } },
    sharp: options.failSharp ? { __esModule: true, get default() { throw Error("private-native-module"); } }
      : options.realSharp ? require("sharp") : sharpMock,
  }, env, { process: { env, cwd: () => root, platform: process.platform, arch: process.arch },
    window: options.browser ? {} : undefined,
    Date: class extends Date { static now() { return time * 1000; } },
    console: {
      warn(...args) {
        if (options.failLog) throw Error("synthetic logging failure");
        logs.push(args);
      },
      info: (...args) => logs.push(args),
      error: (...args) => logs.push(args),
    },
  });
  return { POST: h.load(routePath).POST, loadDb: () => h.load("src/lib/db.ts").prisma, work, logs, constructors, env };
}

async function expectUnavailable(h, req, code, category, preceding = []) {
  const response = await h.POST(req);
  assert.equal(response.status, code);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), unavailable);
  assert.deepEqual(h.logs, category ? [...preceding, [`RELEASE_PROBE_${category}`]] : preceding);
}

test("the POST signs the exact Vercel runtime identity and returns only permitted evidence", async () => {
  const h = fixture();
  const response = await h.POST(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), success);
  assert.deepEqual(h.work, ["cwd", "cert-path", "cert-bytes", "webp", "load-prisma", "transaction",
    "SET TRANSACTION READ ONLY", "SELECT 1 AS probe", "SHOW transaction_read_only", "SHOW transaction_isolation"]);
  assert.deepEqual(h.logs, passedUrlLog);
});

test("native Sharp converts the embedded JPEG on the local platform with a mocked database", async () => {
  const h = fixture({ realSharp: true });
  const response = await h.POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), success);
  assert.deepEqual(h.logs, passedUrlLog);
});

test("skips a loaded filename-less cache entry before the matching native module", async () => {
  const h = fixture({ filenameLess: true });
  const response = await h.POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), success);
  assert.deepEqual(h.logs, passedUrlLog);
});

const deniedRequests = [
  ["missing authorization", {}, { auth: null }, "AUTHORIZATION_MISSING"],
  ["wrong signing key", {}, { auth: authorization({ signingKey: otherKey }) }, "SIGNATURE_INVALID"],
  ["malformed authorization", {}, { auth: "Bearer synthetic-sensitive-value" }, "AUTHORIZATION_FORMAT_INVALID"],
  ["noncanonical encoding", {}, { auth: `Bearer v1.A.${"A".repeat(86)}` }, "TOKEN_ENCODING_INVALID"],
  ["signed payload with invalid JSON", {}, { auth: authorization({ rawPayload: "synthetic-claim" }) }, "CLAIM_JSON_INVALID"],
  ["signed payload with invalid claim shape", {}, { auth: authorization({ payload: ["synthetic-claim"] }) }, "CLAIM_SHAPE_INVALID"],
  ["missing verification key", { key: "" }, {}, "ADMISSION_EXCEPTION"],
  ["expired signed authorization", {}, { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, host, now - 200, now] }) }, "TIME_REJECTED"],
  ["signed authorization longer than five minutes", {}, { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, host, now, now + 301] }) }, "TIME_REJECTED"],
  ["future issue time", {}, { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, host, now + 1, now + 120] }) }, "TIME_REJECTED"],
  ["wrong probe audience", {}, { auth: authorization({ payload: ["other", deploymentId, host, now, now + 120] }) }, "CLAIM_AUDIENCE_MISMATCH"],
  ["another deployment ID", { env: { VERCEL_DEPLOYMENT_ID: "dpl_DifferentCandidate1234" } },
    { extraHeaders: { "x-vercel-deployment-id": deploymentId } }, "CLAIM_DEPLOYMENT_ID_MISMATCH"],
  ["missing deployment ID", { env: { VERCEL_DEPLOYMENT_ID: undefined } }, {}, "DEPLOYMENT_ID_MISSING"],
  ["malformed deployment ID", { env: { VERCEL_DEPLOYMENT_ID: "unexpected-value" } }, {}, "DEPLOYMENT_ID_FORMAT_INVALID"],
  ["missing platform marker", { env: { VERCEL: undefined } }, {}, "PLATFORM_MARKER_MISSING"],
  ["wrong platform marker", { env: { VERCEL: "0" } }, {}, "PLATFORM_MARKER_MISMATCH"],
  ["missing project", { env: { VERCEL_PROJECT_ID: undefined } }, {}, "PROJECT_MISSING"],
  ["wrong project", { env: { VERCEL_PROJECT_ID: "prj_unrelated" } }, {}, "PROJECT_MISMATCH"],
  ["missing environment", { env: { VERCEL_ENV: undefined } }, {}, "ENVIRONMENT_MISSING"],
  ["non-production environment", { env: { VERCEL_ENV: "preview" } }, {}, "ENVIRONMENT_MISMATCH"],
  ["non-production target", { env: { VERCEL_TARGET_ENV: "preview" } }, {}, "TARGET_MISMATCH"],
  ["missing environment target", { env: { VERCEL_TARGET_ENV: undefined } }, {}, "TARGET_MISSING"],
  ["missing runtime region", { env: { VERCEL_REGION: undefined } }, {}, "REGION_MISSING"],
  ["unexpected runtime region", { env: { VERCEL_REGION: "sfo1" } }, {}, "REGION_MISMATCH"],
  ["missing generated hostname", { env: { VERCEL_URL: undefined } }, {}, "DEPLOYMENT_HOST_MISSING"],
  ["incorrect request host", {}, { headerHost: "other.vercel.app" }, "HOST_MISMATCH"],
  ["incorrect request hostname with matching Host header", {}, { headerHost: host, requestHost: "other.vercel.app" }, "ORIGIN_MISMATCH"],
  ["wrong signed hostname", {}, { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, "other.vercel.app", now, now + 120] }) }, "CLAIM_HOST_MISMATCH"],
  ...["gallery-peach-gamma-87.vercel.app", "gallery-divyang-pipaliyas-projects.vercel.app", "gallery-git-main-divyang-pipaliyas-projects.vercel.app"].map((alias) =>
    [`production alias ${alias}`, { env: { VERCEL_URL: alias } }, { requestHost: alias,
      auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, alias, now, now + 120] }) }, "DEPLOYMENT_HOST_FORMAT_INVALID"]),
  ["query parameters", {}, { requestPath: `${basePath}?x=1` }, "PATH_OR_URL_COMPONENT_REJECTED"],
  ["plain HTTP", {}, { protocol: "http" }, "ORIGIN_MISMATCH"],
  ["wrong method", {}, { method: "GET" }, "METHOD_REJECTED"],
  ["fixed cutoff", { time: cutoff }, { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, host, cutoff - 1, cutoff + 120] }) }],
  ["insufficient time left for the function budget", { time: cutoff - 16 },
    { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, host, cutoff - 30, cutoff] }) }, "WINDOW_BUDGET_REJECTED"],
  ["signed expiry past the sealed cutoff", { time: cutoff - 100 },
    { auth: authorization({ payload: ["gallery:release-probe:v1", deploymentId, host, cutoff - 100, cutoff + 100] }) }, "TIME_REJECTED"],
];

for (const [label, options, args, category] of deniedRequests) {
  test(`fail closed before filesystem, Sharp or Prisma work: ${label}`, async () => {
    const h = fixture(options);
    await expectUnavailable(h, request(args), 404, category);
    assert.deepEqual(h.work, []);
  });
}

test("a missing Host header is logged once, ahead of a missing bearer", async () => {
  const h = fixture();
  await expectUnavailable(h, new Request(`https://${host}${basePath}`, { method: "POST" }), 404, "HOST_MISSING");
  assert.deepEqual(h.work, []);
});

test("the probe denies access even if its log sink throws", async () => {
  const h = fixture({ failLog: true });
  await expectUnavailable(h, request({ auth: null }), 404);
  assert.deepEqual(h.work, []);
});

test("an unparseable request URL returns only the generic denial and a category", async () => {
  const h = fixture();
  const req = request();
  await expectUnavailable(h, { method: req.method, headers: req.headers, url: "not-an-absolute-URL" }, 404, "REQUEST_URL_INVALID");
  assert.deepEqual(h.work, []);
});

const rejectedUrls = [
  ["missing binding", undefined, predicateStatuses("UNVERIFIED", { bindingPresent: "MISMATCH" })],
  ["empty binding", "", predicateStatuses("UNVERIFIED", { bindingPresent: "MISMATCH" })],
  ["malformed binding", "private-unparseable-url", predicateStatuses("UNVERIFIED", { bindingPresent: "MATCH", validUrl: "MISMATCH" })],
  ["protocol", connection.replace("postgresql:", "http:"), { protocol: "MISMATCH" }],
  ["pooler hostname", connection.replace(dbHost, "private-host.invalid"), { poolerHostname: "MISMATCH" }],
  ["pooler port", connection.replace(":6543/", ":5432/"), { poolerPort: "MISMATCH" }],
  ["database path", connection.replace("/postgres?", "/private-database?"), { databasePath: "MISMATCH" }],
  ["username", connection.replace("hzwyxlkkjnchptsmuzmw", "other-project"), { usernameMatches: "MISMATCH" }],
  ["malformed username encoding", connection.replace("postgres.hz", "%GG.hz"),
    predicateStatuses("UNVERIFIED", { bindingPresent: "MATCH", validUrl: "MISMATCH" })],
  ["password", connection.replace(":synthetic-secret", ""), { passwordPresent: "MISMATCH" }],
  ["fragment", `${connection}#private-fragment`, { noFragment: "MISMATCH" }],
  ["duplicate option", `${connection}&sslmode=disable`, { uniqueOptions: "MISMATCH" }],
  ["unapproved option", `${connection}&private-option=private-value`, { allowedOptions: "MISMATCH" }],
  ["schema", `${connection}&schema=private-schema`, { schema: "MISMATCH" }],
  ["ambiguous numeric option", `${connection}&connection_limit=0`, { allowedOptions: "MISMATCH" }],
  ["ambiguous pooler flag", `${connection}&pgbouncer=1`, { allowedOptions: "MISMATCH" }],
  ["alternate host option", `${connection}&host=private-value`, { allowedOptions: "MISMATCH" }],
  ["simultaneous mismatches", connection.replace(":6543/", ":5432/").replace("sslaccept=strict", "sslaccept=accept_invalid_certs") +
    "&private-option=private-value&private-option=another-private-value#private-fragment",
    { poolerPort: "MISMATCH", strictTls: "MISMATCH", uniqueOptions: "MISMATCH", allowedOptions: "MISMATCH", noFragment: "MISMATCH" }],
];

for (const [label, url, overrides] of rejectedUrls) {
  test(`URL guard rejects ${label} before diagnostic work and reports only fixed predicate statuses`, async () => {
    const h = fixture({ env: { DATABASE_URL: url } });
    const statuses = predicateStatuses("MATCH", overrides);
    await expectUnavailable(h, request(), 503, `RUNTIME_DATABASE_URL_INVALID ${JSON.stringify(statuses)}`);
    assert.deepEqual(h.work, []);
  });
}

test("URL guard accepts the original approved configuration", async () => {
  const h = fixture({ missingCert: true });
  await expectUnavailable(h, request(), 503, "RUNTIME_CERTIFICATE_RESOLUTION_FAILED", passedUrlLog);
  assert.deepEqual(h.work, ["cwd", "cert-path"]);
});

const failedChecks = [
  ["missing certificate", { missingCert: true }, false, "CERTIFICATE_RESOLUTION_FAILED"],
  ["certificate at an unexpected path", { redirectCert: true }, false, "CERTIFICATE_RESOLUTION_FAILED"],
  ["wrong certificate bytes", { wrongCert: true }, false, "CERTIFICATE_DIGEST_MISMATCH"],
  ["Sharp initialization failure", { failSharp: true }, false, "SHARP_INITIALIZATION_FAILED"],
  ["missing native Sharp binding", { noNative: true }, false, "NATIVE_BINDING_VERIFICATION_FAILED"],
  ["Sharp conversion failure", { failWebp: true }, false, "IMAGE_CONVERSION_FAILED"],
  ["unexpected image format", { format: "jpeg" }, false, "IMAGE_CONVERSION_FAILED"],
  ["Prisma initialization failure", { failPrisma: true }, true, "PRISMA_INITIALIZATION_FAILED"],
  ["database connectivity failure", { failDatabase: true }, true, "DATABASE_CONNECTION_OR_TRANSACTION_FAILED"],
  ["unexpected SELECT 1 result", { dbSelect: 0 }, true, "DATABASE_CONNECTION_OR_TRANSACTION_FAILED"],
  ["read-write transaction", { readOnly: "off" }, true, "DATABASE_READ_ONLY_OR_ISOLATION_FAILED"],
  ["nondefault transaction isolation", { isolation: "repeatable read" }, true, "DATABASE_READ_ONLY_OR_ISOLATION_FAILED"],
];

for (const [label, options, databaseReached, category] of failedChecks) {
  test(`return a generic uncached probe failure: ${label}`, async () => {
    const h = fixture(options);
    await expectUnavailable(h, request(), 503, `RUNTIME_${category}`, passedUrlLog);
    assert.equal(h.work.includes("load-prisma"), databaseReached);
  });
}

test("logs only the fixed category if the diagnostic module fails to load", async () => {
  const h = fixture({ failProbeImport: true });
  await expectUnavailable(h, request(), 503, "RUNTIME_MODULE_IMPORT_FAILED");
  assert.deepEqual(h.work, []);
});

test("a failing runtime log sink preserves the generic denial", async () => {
  const h = fixture({ failLog: true, failWebp: true });
  await expectUnavailable(h, request(), 503, undefined, passedUrlLog);
  assert.equal(h.work.includes("load-prisma"), false);
});

test("a cutoff crossed during filesystem work stops before certificate read, Sharp and Prisma", async () => {
  const h = fixture({ expireAtCertificate: true });
  await expectUnavailable(h, request(), 404, "RUNTIME_CUTOFF_EXPIRED");
  assert.deepEqual(h.work, ["cwd", "cert-path"]);
});

const withoutTls = connection.split("?")[0];
const wrongTls = `${withoutTls}?sslmode=disable&sslaccept=accept_invalid_certs&sslcert=private-path.crt`;
for (const [label, raw] of [["missing", withoutTls], ["incorrect", wrongTls]]) {
  test(`the application and probe share one validated client override when TLS options are ${label}`, async () => {
    const h = fixture({ realSingleton: true, env: { DATABASE_URL: raw } });
    h.loadDb();
    const response = await h.POST(request());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), success);
    assert.equal(h.constructors.length, 1);
    assert.equal(h.constructors[0][0].datasourceUrl, connection);
    assert.equal(h.env.DATABASE_URL, raw);
    assert.equal(h.work.filter((stage) => stage === "cert-bytes").length, 1);
    assert.deepEqual(h.logs, successUrlLogs(predicateStatuses("MATCH", {
      tlsRequired: "MISMATCH", strictTls: "MISMATCH", certificateName: "MISMATCH",
    })));
  });
}

test("the installed Prisma constructor accepts the exact approved override and preserves encoded credentials and pooling options", async () => {
  const raw = `${withoutTls.replace("postgres.hz", "postgres%2Ehz").replace("synthetic-secret", "fake%40%3A%25%2F%3Fword")}?pgbouncer=true&connection_limit=3&pool_timeout=0&connect_timeout=7&socket_timeout=20&statement_cache_size=0&schema=public`;
  const h = fixture({ realSingleton: true, nativeConstructor: true, env: { DATABASE_URL: raw } });
  const client = h.loadDb();
  assert.equal(typeof client.$transaction, "function");
  assert.equal(h.constructors.length, 1);
  const effective = new URL(h.constructors[0][0].datasourceUrl);
  const input = new URL(raw);
  assert.equal(effective.username, input.username);
  assert.equal(effective.password, input.password);
  assert.equal(effective.host, input.host);
  assert.equal(effective.pathname, input.pathname);
  for (const [name, value] of input.searchParams) assert.equal(effective.searchParams.get(name), value);
  assert.equal(effective.searchParams.get("sslmode"), "require");
  assert.equal(effective.searchParams.get("sslaccept"), "strict");
  assert.equal(effective.searchParams.get("sslcert"), "prod-ca-2021.crt");
  await client.$disconnect();
});

test("an already compliant binding is passed to Prisma unchanged", () => {
  const h = fixture({ realSingleton: true });
  h.loadDb();
  assert.equal(h.constructors[0][0].datasourceUrl, connection);
});

for (const [label, env] of [
  ["development", { NODE_ENV: "development", VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_TARGET_ENV: undefined, VERCEL_REGION: undefined, VERCEL_DEPLOYMENT_ID: undefined }],
  ["local production build", { NODE_ENV: "production", VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_TARGET_ENV: undefined, VERCEL_REGION: undefined, VERCEL_DEPLOYMENT_ID: undefined }],
  ["preview", { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview" }],
  ["Vercel production build", { NEXT_PHASE: "phase-production-build", VERCEL_REGION: undefined }],
]) {
  test(`${label} preserves the ordinary Prisma constructor`, () => {
    const h = fixture({ realSingleton: true, env: { ...env, DATABASE_URL: undefined } });
    h.loadDb();
    assert.equal(h.constructors[0].length, 0);
    assert(!h.work.includes("cert-bytes"));
  });
}

for (const [label, options, code] of [
  ["missing CA", { missingCert: true }, "CERTIFICATE_RESOLUTION_FAILED"],
  ["invalid CA", { wrongCert: true }, "CERTIFICATE_DIGEST_MISMATCH"],
  ["invalid identity", { env: { DATABASE_URL: connection.replace(dbHost, "other.invalid") } }, "DATABASE_URL_INVALID"],
  ["inconsistent context", { env: { VERCEL_TARGET_ENV: "preview" } }, "DATABASE_RUNTIME_CONTEXT_INVALID"],
  ["incomplete Vercel runtime context", { env: { VERCEL_ENV: undefined, VERCEL_TARGET_ENV: undefined, VERCEL_REGION: undefined } }, "DATABASE_RUNTIME_CONTEXT_INVALID"],
  ["Vercel runtime marked as build", { env: { NEXT_PHASE: "phase-production-build", DATABASE_URL: undefined } }, "DATABASE_URL_INVALID"],
  ["browser import", { browser: true }, "PRODUCTION_DATABASE_SERVER_ONLY"],
]) {
  test(`the application fails before Prisma for ${label}`, () => {
    const h = fixture({ realSingleton: true, ...options });
    assert.throws(h.loadDb, (error) => error.message === code && !JSON.stringify(error).includes("synthetic-secret"));
    assert.equal(h.constructors.length, 0);
  });
}

test("a production constructor failure is sanitized with no fallback client", () => {
  const h = fixture({ realSingleton: true, failConstructor: true });
  assert.throws(h.loadDb, (error) => error.message === "PRODUCTION_PRISMA_INITIALIZATION_FAILED" && !error.cause);
  assert.equal(h.constructors.length, 1);
});
