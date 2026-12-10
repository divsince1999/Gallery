/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");

const owner = "11111111-1111-4111-8111-111111111111";
const guardsPath = "src/lib/auth-guards.ts";
const firstPassword = "fixture-start-password";
const secret = "fixture-updated-password";

function withSession(db, session) {
  return harness({ "src/lib/db.ts": { prisma: db }, "src/lib/auth.ts": { authOptions: {} },
    "next-auth": { getServerSession: async () => session } });
}

test("password policy prevents bcrypt truncation and validates Unicode by UTF-8 bytes", () => {
  const { fitsBcrypt, validNewAccountPassword } = harness().load("src/lib/account-password-policy.ts");
  assert.ok(validNewAccountPassword("🎞".repeat(18)));
  for (const value of ["🎞".repeat(19), "x".repeat(73), " ".repeat(20), "too short", "012345678901\u0000", null]) {
    assert.equal(validNewAccountPassword(value), false);
  }
  assert.ok(fitsBcrypt("legacy"));
  assert.equal(fitsBcrypt("🎞".repeat(19)), false);
});

test("unversioned or stale signed sessions cannot authenticate; live role and suspension still apply", async () => {
  const identity = { id: owner, email: "fixture@example.invalid", role: "PHOTOGRAPHER", status: "ACTIVE", sessionRevision: 2 };
  const db = { photographer: { findUnique: async () => identity } };
  for (const revision of [undefined, "2", 1, -1, NaN]) {
    const guards = withSession(db, { user: { id: owner, sessionRevision: revision } }).load(guardsPath);
    await assert.rejects(guards.requireActivePhotographer(), error => error.code === "UNAUTHENTICATED");
  }
  const guards = withSession(db, { user: { id: owner, sessionRevision: 2, role: "ADMIN" } }).load(guardsPath);
  assert.equal((await guards.requireActivePhotographer()).role, "PHOTOGRAPHER");
  await assert.rejects(guards.requireAdmin(), error => error.code === "FORBIDDEN_ADMIN_REQUIRED");
  identity.status = "SUSPENDED";
  await assert.rejects(guards.requireActivePhotographer(), error => error.code === "ACCOUNT_SUSPENDED");
});

test("sign-in captures the database revision; refreshing a JWT never upgrades its revision", async () => {
  const user = { id: owner, email: "fixture@example.invalid", name: "Fixture", role: "PHOTOGRAPHER", status: "ACTIVE", sessionRevision: 4, passwordHash: "hash-fixture" };
  const h = harness({ "next-auth/providers/credentials": config => config,
    "src/lib/db.ts": { prisma: { photographer: { findUnique: async () => user } } }, bcryptjs: { compare: async () => true } });
  const { authOptions } = h.load("src/lib/auth.ts");
  const signedIn = await authOptions.providers[0].authorize({ email: user.email, password: firstPassword });
  assert.equal(signedIn.sessionRevision, 4);
  const token = await authOptions.callbacks.jwt({ token: {}, user: signedIn });
  user.sessionRevision = 5;
  const refreshed = await authOptions.callbacks.jwt({ token, trigger: "update", session: { sessionRevision: 5 } });
  assert.equal(refreshed.sessionRevision, 4);
  assert.equal((await authOptions.callbacks.session({ token: refreshed, session: { user: {} } })).user.sessionRevision, 4);
});

test("unauthenticated password changes and non-admin recovery requests stop before credential mutation", async () => {
  class AuthError extends Error {}
  const h = harness({ "src/lib/auth-guards.ts": { AuthError, requireActivePhotographer: async () => { throw new AuthError(); },
    requireAdmin: async () => { throw new AuthError(); } },
    "src/lib/account-security.ts": { changeOwnPassword: forbidden, issuePhotographerRecovery: forbidden } });
  assert.match((await h.load("src/app/dashboard/profile/password-action.ts").changePasswordAction(new FormData())).error, /active sign-in/);
  assert.match((await h.load("src/app/admin/photographers/[id]/recovery-action.ts").issueRecoveryAction(owner,"forgotten",true)).error, /active administrator/);
});

test("development PostgreSQL: password change, recovery replacement, expiry and concurrent redemption", {
  skip: process.env.GALLERY_RUN_DEV_DB_TESTS !== "1",
}, async () => {
  for (const target of [process.env.DATABASE_URL, process.env.DIRECT_URL].filter(Boolean)) {
    const url = new URL(target);
    assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
    assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
    assert.equal(url.pathname, "/postgres");
    assert.equal(url.searchParams.has("host") || url.searchParams.has("port"), false);
  }
  const db = new PrismaClient(), peer = new PrismaClient();
  const namespace = randomUUID();
  const admin = { id: randomUUID(), email: `recovery-${namespace}-admin@test.internal`, role: "ADMIN", sessionRevision: 0 };
  const otherAdmin = { id: randomUUID(), email: `recovery-${namespace}-other@test.internal`, role: "ADMIN", sessionRevision: 0 };
  const photographer = { id: randomUUID(), email: `recovery-${namespace}-photo@test.internal`, role: "PHOTOGRAPHER", sessionRevision: 0 };
  const fixtures = [admin, otherAdmin, photographer];
  const ids = fixtures.map(account => account.id);
  const get = () => db.photographer.findUnique({ where: { id: photographer.id } });
  const service = (client) => harness({ "src/lib/db.ts": { prisma: client }, bcryptjs: bcrypt }).load("src/lib/account-security.ts");
  const security = service(db);
  const authenticate = revision => withSession(db, { user: { id: photographer.id, sessionRevision: revision } }).load(guardsPath).requireActivePhotographer();
  try {
    const passwordHash = await bcrypt.hash(firstPassword, 10);
    await db.photographer.createMany({ data: fixtures.map(fixture => ({...fixture,passwordHash})) });
    assert.equal((await authenticate(0)).id,photographer.id);
    assert.match((await security.changeOwnPassword(photographer,"incorrect",secret,secret)).error,/incorrect/);
    assert.match((await security.changeOwnPassword(photographer,firstPassword,"short","short")).error,/12 characters/);
    assert.match((await security.changeOwnPassword(photographer,firstPassword,secret,"mismatch")).error,/match/);
    assert.equal((await security.changeOwnPassword(photographer,firstPassword,secret,secret)).success,true);
    await assert.rejects(authenticate(0), error=>error.code==="UNAUTHENTICATED");
    assert.ok(await bcrypt.compare(secret,(await get()).passwordHash));
    assert.equal((await authenticate(1)).id,photographer.id);

    assert.match((await security.issuePhotographerRecovery(admin,photographer.id,"forgotten",false)).error,/Confirm/);
    assert.match((await security.issuePhotographerRecovery(admin,otherAdmin.id,"forgotten",true)).error,/active administrator/);
    assert.match((await security.issuePhotographerRecovery({...photographer,role:"ADMIN",sessionRevision:1},otherAdmin.id,"forgotten",true)).error,/active administrator/);
    assert.match((await security.issuePhotographerRecovery({...admin,sessionRevision:99},photographer.id,"forgotten",true)).error,/active administrator/);
    await db.photographer.update({where:{id:otherAdmin.id},data:{status:"SUSPENDED"}});
    assert.match((await security.issuePhotographerRecovery(otherAdmin,photographer.id,"forgotten",true)).error,/active administrator/);
    const issueAt=Date.now();
    const expired=await security.issuePhotographerRecovery(admin,photographer.id,"forgotten",true);
    assert.ok(expired.code && Math.abs(Date.parse(expired.expiresAt)-issueAt-1800000)<15000);
    await assert.rejects(authenticate(1), error=>error.code==="UNAUTHENTICATED");
    assert.equal((await get()).recoveryHash,createHash("sha256").update(expired.code).digest("hex"));
    await db.photographer.update({where:{id:photographer.id},data:{recoveryExpiresAt:new Date(0)}});
    assert.match((await security.redeemPhotographerRecovery(expired.code,secret,secret)).error,/invalid, expired/);
    const previous=await security.issuePhotographerRecovery(admin,photographer.id,"replacement",true);
    const replacement=await security.issuePhotographerRecovery(admin,photographer.id,"replacement",true);
    assert.ok(previous.code && replacement.code && previous.code!==replacement.code);
    assert.match((await security.redeemPhotographerRecovery(previous.code,secret,secret)).error,/invalid, expired/);
    const tampered=replacement.code.slice(0,-1)+(replacement.code.endsWith("a")?"b":"a");
    assert.match((await security.redeemPhotographerRecovery(tampered,secret,secret)).error,/invalid, expired/);
    const recoveryPassword="fixture-recovered-password";
    const attempts=await Promise.all([security,service(peer)].map(client=>client.redeemPhotographerRecovery(replacement.code,recoveryPassword,recoveryPassword)));
    assert.equal(attempts.filter(result=>result.success).length,1);
    assert.equal(attempts.filter(result=>result.error?.includes("already used")).length,1);
    const finished=await get();
    assert.equal(finished.recoveryHash,null);
    assert.equal(finished.recoveryExpiresAt,null);
    assert.ok(await bcrypt.compare(recoveryPassword,finished.passwordHash));
    await assert.rejects(authenticate(finished.sessionRevision-1),error=>error.code==="UNAUTHENTICATED");
    const logs=await db.auditLog.findMany({where:{targetId:photographer.id},select:{action:true,reason:true,metadata:true}});
    assert.equal(logs.filter(log=>log.action==="PHOTOGRAPHER_RECOVERY_COMPLETED").length,1);
    for(const sensitive of [previous.code,replacement.code,expired.code,secret,recoveryPassword,finished.passwordHash]) {
      assert.ok(!JSON.stringify(logs).includes(sensitive),"Audit must omit credentials");
    }

    await db.photographer.update({where:{id:photographer.id},data:{status:"SUSPENDED"}});
    const suspended=await security.issuePhotographerRecovery(admin,photographer.id,"compromise",true);
    assert.equal((await security.redeemPhotographerRecovery(suspended.code,secret,secret)).success,true);
    const stillSuspended=await get();
    assert.equal(stillSuspended.status,"SUSPENDED");
    await assert.rejects(authenticate(stillSuspended.sessionRevision),error=>error.code==="ACCOUNT_SUSPENDED");
  } finally {
    await db.auditLog.deleteMany({where:{targetId:{in:ids},actorId:{in:ids}}});
    await db.photographer.deleteMany({where:{id:{in:ids},email:{in:fixtures.map(f=>f.email)}}});
    assert.equal(await db.auditLog.count({where:{targetId:{in:ids}}}),0);
    assert.equal(await db.photographer.count({where:{id:{in:ids}}}),0);
    await Promise.all([db.$disconnect(),peer.$disconnect()]);
  }
});
