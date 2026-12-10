/* eslint-disable @typescript-eslint/no-require-imports */
// Development DB tests only. Never loads real storage credentials into the child.
const fs = require("node:fs");
const path = require("node:path");
const { parseEnv } = require("node:util");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const config = parseEnv(fs.readFileSync(path.join(root, ".env"), "utf8"));
function approved(value) {
  try {
    const url = new URL(value);
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "aws-0-ap-northeast-2.pooler.supabase.com" &&
      decodeURIComponent(url.username) === "postgres.ctakeggqzevyvnijwayy" && ["5432", "6543"].includes(url.port) &&
      url.pathname === "/postgres" && !url.searchParams.has("host") && !url.searchParams.has("port");
  } catch { return false; }
}
if (!approved(config.DATABASE_URL) || (config.DIRECT_URL && !approved(config.DIRECT_URL))) {
  throw new Error("Refusing integration access: approved development database not verified");
}
const env = { ...process.env, DATABASE_URL: config.DATABASE_URL, DIRECT_URL: config.DIRECT_URL,
  GALLERY_RUN_DEV_DB_TESTS: "1", R2_ACCOUNT_ID: "00000000000000000000000000000000",
  R2_ACCESS_KEY_ID: "offline-only", R2_SECRET_ACCESS_KEY: "offline-only",
  R2_BUCKET_NAME: "offline-private", R2_PUBLIC_BUCKET_NAME: "offline-public" };
delete env.CRON_SECRET;
const redact = (input) => {
  let output = input;
  for (const [key, value] of Object.entries(config)) {
    if (value && value.length > 4 && /(SECRET|KEY|TOKEN|DATABASE_URL|DIRECT_URL|PASSWORD)/i.test(key)) output = output.split(value).join("[redacted]");
  }
  return output.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-connection]");
};
async function main() {
  const suite = process.argv[2];
  if (suite === "--cleanup-workers") {
    const ids = process.argv.slice(3);
    if (!ids.length || !ids.every((id) => /^[a-f\d-]{36}$/i.test(id))) throw new Error("Explicit test-owned UUIDs required");
    process.env.DATABASE_URL = env.DATABASE_URL;
    const { PrismaClient } = require("@prisma/client");
    const db = new PrismaClient();
    try {
      await db.$transaction(async (tx) => {
        const owners = await tx.photographer.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
        if (owners.some((owner) => !/^worker_test_\d+_(active|suspended)@test\.internal$/.test(owner.email))) throw new Error("Refusing cleanup of non-worker fixtures");
        const owned = owners.map((owner) => owner.id);
        await tx.photo.deleteMany({ where: { event: { photographerId: { in: owned } } } });
        await tx.event.deleteMany({ where: { photographerId: { in: owned } } });
        await tx.photographer.deleteMany({ where: { id: { in: owned } } });
      }, { maxWait: 15000, timeout: 30000 });
      if (await db.photographer.count({ where: { id: { in: ids } } }) !== 0) throw new Error("Cleanup verification failed");
      console.log("Verified scoped worker-fixture cleanup: no supplied test-owned photographers remain.");
    } finally { await db.$disconnect(); }
    return;
  }
  const allowed = ["phase2a-worker-concurrency.test.js", "phase2a-authorization.test.js", "phase2a-reconciliation.test.js", "private-derivative-delivery.test.js", "phase2b-admin.test.js", "gallery-access.test.js", "event-upload-quota.test.js", "photographer-pilot.test.js", "event-deletion.test.js", "storage-fencing.test.js", "account-recovery.test.js"];
  if (!allowed.includes(suite)) throw new Error("Unapproved integration suite");
  console.log("Verified Seoul development target; synthetic storage configuration; streaming sanitized test output.");
  const log = path.join(root, ".next", "cache", "processing-reliability", `${suite}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, "");
  const child = spawn(process.execPath, ["--require", path.join(__dirname, "helpers/no-storage-requests.cjs"), "--test", path.join(__dirname, suite)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n"); buffer = lines.pop();
      for (const line of lines) { const safe = redact(line) + "\n"; process.stdout.write(safe); fs.appendFileSync(log, safe); }
    });
    stream.on("end", () => { if (buffer) { const safe = redact(buffer); process.stdout.write(safe); fs.appendFileSync(log, safe); } });
  }
  child.on("error", () => { console.error("Integration test process could not start"); process.exitCode = 1; });
  child.on("close", (code) => { process.exitCode = code ?? 1; });
}
main().catch((error) => { console.error(redact(String(error))); process.exitCode = 1; });
