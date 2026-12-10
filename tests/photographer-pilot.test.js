/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");

const CREATE = "src/app/dashboard/events/actions.ts";
const ADMIT = "src/app/admin/photographers/new/actions.ts";
const SIGNUP = "src/app/(auth)/actions.ts";
const account = "11111111-1111-4111-8111-111111111111";
const secret = "synthetic-test-password";
const form = (values) => {
  const result = new FormData();
  for (const [key, value] of Object.entries(values)) result.set(key, value);
  return result;
};
const eventForm = (otherOwner) => form({ name: "Pilot fixture", clientName: "Fixture", date: "2026-12-09",
  galleryAccessMode: "link", ...(otherOwner ? { photographerId: otherOwner } : {}) });
const admissionForm = (email) => form({ name: "Pilot invite fixture", email, password: secret, role: "ADMIN", status: "SUSPENDED" });

test("event cap validates configuration and pilot signup is closed by default", () => {
  const { retainedEventLimit, publicPhotographerSignupEnabled } = harness().load("src/lib/photographer-pilot.ts");
  assert.equal(retainedEventLimit({}), 3);
  assert.equal(retainedEventLimit({ GALLERY_PHOTOGRAPHER_MAX_RETAINED_EVENTS: "7" }), 7);
  for (const value of ["", "0", "-2", "1.1", "3e2", "2147483648"]) {
    assert.equal(retainedEventLimit({ GALLERY_PHOTOGRAPHER_MAX_RETAINED_EVENTS: value }), null);
  }
  assert.equal(publicPhotographerSignupEnabled({}), false);
  assert.equal(publicPhotographerSignupEnabled({ GALLERY_PHOTOGRAPHER_REGISTRATION: "OPEN" }), false);
  assert.equal(publicPhotographerSignupEnabled({ GALLERY_PHOTOGRAPHER_REGISTRATION: "open" }), true);
});

test("closed signup rejects the server action without reading or creating an account; open is explicit", async () => {
  const fields = form({ name: "Fixture", email: "outside@example.invalid", password: secret });
  for (const env of [{}, { GALLERY_PHOTOGRAPHER_REGISTRATION: "closed" }, { GALLERY_PHOTOGRAPHER_REGISTRATION: "invalid" }]) {
    const { signup } = harness({ bcryptjs: { hash: forbidden }, "next/navigation": { redirect: forbidden } }, env).load(SIGNUP);
    assert.match((await signup(fields)).error, /registration is closed/i);
  }
  let output;
  const h = harness({ bcryptjs: { hash: async () => "hash-fixture" },
    "next/navigation": { redirect: (url) => assert.equal(url, "/login?registered=true") },
    "src/lib/db.ts": { prisma: { photographer: { findUnique: async () => null,
      create: async ({data}) => { output = data; } } } },
  }, { GALLERY_PHOTOGRAPHER_REGISTRATION: "open" });
  await h.load(SIGNUP).signup(fields);
  assert.equal(output.role, "PHOTOGRAPHER");
  assert.equal(output.status, "ACTIVE");
});

test("invalid quota does not attempt a transaction; unavailable administrator cannot provision", async () => {
  class AuthError extends Error {}
  const h = harness({ bcryptjs: { hash: forbidden }, crypto: { randomBytes: forbidden },
    "next/navigation": { notFound: forbidden, redirect: forbidden },
    "src/lib/auth-guards.ts": { AuthError, requireActivePhotographer: async () => ({ id: account }),
      requireAdmin: async () => { throw new AuthError("restricted"); } },
  }, { GALLERY_PHOTOGRAPHER_MAX_RETAINED_EVENTS: "bad" });
  assert.match((await h.load(CREATE).createEvent(eventForm())).error, /temporarily unavailable/);
  assert.match((await h.load(ADMIT).admitPhotographer(null, admissionForm("candidate@example.invalid"))).error, /active administrator/);
});

test("real PostgreSQL serializes event creation and admission requires a live administrator", {
  skip: process.env.GALLERY_RUN_DEV_DB_TESTS !== "1",
}, async () => {
  for (const target of [process.env.DATABASE_URL, process.env.DIRECT_URL].filter(Boolean)) {
    const url = new URL(target);
    assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
    assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
    assert.equal(url.pathname, "/postgres");
    assert.equal(url.searchParams.has("host") || url.searchParams.has("port"), false);
  }
  const db = new PrismaClient(), concurrent = new PrismaClient();
  const tag = randomUUID();
  const email = (name) => `pilot-quota-${tag}-${name}@test.internal`;
  const owner = randomUUID(), separate = randomUUID(), admin = randomUUID(), absent = randomUUID();
  const emails = [email("owner"), email("separate"), email("admin"), email("admitted"), email("denied"), email("outside")];
  const notFound = new Error("not found");
  class ActionRedirect extends Error { constructor(url) { super(url); } }
  function app(client, id) {
    return harness({ "src/lib/db.ts": { prisma: client }, bcryptjs: bcrypt, crypto: require("node:crypto"),
      "src/lib/auth-guards.ts": { AuthError: class extends Error {}, requireActivePhotographer: async () => ({ id, sessionRevision: 0 }),
        requireAdmin: async () => ({ id, sessionRevision: 0 }) },
      "@aws-sdk/s3-request-presigner": { getSignedUrl: forbidden },
      "next/navigation": { redirect: (url) => { throw new ActionRedirect(url); }, notFound: () => { throw notFound; } },
    });
  }
  async function response(promise) {
    try { return await promise; } catch (error) {
      if (!(error instanceof ActionRedirect)) throw error;
      return { redirect: error.message };
    }
  }
  const count = (id) => db.event.count({ where: { photographerId: id } });
  const seed = (photographerId, extra = {}) => db.event.create({ data: {
    publicId: randomUUID(), name: "Pilot seeded fixture", clientName: "Fixture", date: new Date(0), photographerId, ...extra,
  }, select: { id: true } });

  try {
    await db.photographer.createMany({ data: [
      { id: owner, email: email("owner"), passwordHash: "fixture" },
      { id: separate, email: email("separate"), passwordHash: "fixture" },
      { id: admin, email: email("admin"), passwordHash: "fixture", role: "ADMIN" },
    ] });
    const ownerApp = app(db, owner);
    const register = ownerApp.load(CREATE).createEvent;
    assert.match((await response(register(eventForm(separate)))).redirect, /\/dashboard\/events\//);
    assert.equal(await count(owner), 1);
    assert.equal(await count(separate), 0);
    const expired = await seed(owner, { status: "PUBLISHED", expiryDate: new Date(0) });
    assert.match((await response(register(eventForm()))).redirect, /\/dashboard\/events\//);
    assert.equal(await count(owner), 3);
    assert.match((await register(eventForm())).error, /retained-event limit/);
    await db.event.update({ where: { id: expired.id }, data: { status: "DRAFT" } });
    assert.match((await register(eventForm())).error, /retained-event limit/);
    await seed(owner, { isBlocked: true });
    const before = await db.event.findMany({ where: { photographerId: owner }, orderBy: { id: "asc" },
      select: { id: true, status: true, isBlocked: true, expiryDate: true } });
    assert.match((await register(eventForm())).error, /retained-event limit/);
    assert.deepEqual(await db.event.findMany({ where: { photographerId: owner }, orderBy: { id: "asc" },
      select: { id: true, status: true, isBlocked: true, expiryDate: true } }), before);

    const separateApp = app(db, separate);
    assert.match((await response(separateApp.load(CREATE).createEvent(eventForm()))).redirect, /\/dashboard\/events\//);
    const blocked = await seed(separate, { isBlocked: true, status: "PUBLISHED" });
    const contender = app(concurrent, separate);
    const race = await Promise.all([response(separateApp.load(CREATE).createEvent(eventForm())),
      response(contender.load(CREATE).createEvent(eventForm()))]);
    assert.equal(race.filter(item => item.redirect).length, 1);
    assert.equal(race.filter(item => item.error?.includes("retained-event limit")).length, 1);
    assert.equal(await count(separate), 3);
    await assert.rejects(ownerApp.load(CREATE).updateEventDetails(blocked.id, eventForm()), notFound);

    assert.match((await ownerApp.load(SIGNUP).signup(admissionForm(email("outside")))).error, /registration is closed/i);
    assert.equal(await db.photographer.count({ where: { email: email("outside") } }), 0);
    await db.photographer.update({ where: { id: owner }, data: { status: "SUSPENDED" } });
    await assert.rejects(register(eventForm()), /Couldn’t create/);
    const upload = (h) => h.load("src/app/dashboard/events/[id]/actions.ts").generateUploadUrl(expired.id,
      { name: "fixture.jpg", size: 24, type: "image/jpeg" });
    assert.equal((await upload(ownerApp)).code, "OPERATION_RESTRICTED");
    assert.equal((await upload(app(db, absent))).code, "OPERATION_RESTRICTED");
    assert.match((await separateApp.load(ADMIT).admitPhotographer(null, admissionForm(email("denied")))).error,
      /active administrator/);

    const administrator = app(db, admin).load(ADMIT).admitPhotographer;
    const admitted = await response(administrator(null, admissionForm(email("admitted").toUpperCase())));
    const record = await db.photographer.findUnique({ where: { email: email("admitted") } });
    assert.ok(record);
    assert.equal(admitted.redirect, `/admin/photographers/${record.id}?admitted=1`);
    assert.equal(record.role, "PHOTOGRAPHER");
    assert.equal(record.status, "ACTIVE");
    assert.ok(await bcrypt.compare(secret, record.passwordHash));
    const logs = await db.auditLog.findMany({ where: { actorId: admin, targetId: record.id, action: "PHOTOGRAPHER_PROVISIONED" } });
    assert.equal(logs.length, 1);
    assert.ok(!JSON.stringify(logs).includes(secret) && !JSON.stringify(logs).includes(record.passwordHash));
    assert.match((await administrator(null, admissionForm(email("admitted")))).error, /already has an account/);
    await db.photographer.update({ where: { id: admin }, data: { status: "SUSPENDED" } });
    assert.match((await administrator(null, admissionForm(email("denied")))).error, /active administrator/);
    assert.equal(await db.photographer.count({ where: { email: email("denied") } }), 0);
  } finally {
    const fixtures = await db.photographer.findMany({ where: { email: { in: emails } }, select: { id: true } });
    const ids = fixtures.map(row => row.id);
    await db.auditLog.deleteMany({ where: { actorId: admin, targetId: { in: ids }, action: "PHOTOGRAPHER_PROVISIONED" } });
    await db.event.deleteMany({ where: { photographerId: { in: ids } } });
    await db.photographer.deleteMany({ where: { id: { in: ids }, email: { in: emails } } });
    assert.equal(await db.event.count({ where: { photographerId: { in: ids } } }), 0);
    assert.equal(await db.photographer.count({ where: { email: { in: emails } } }), 0);
    assert.equal(await db.auditLog.count({ where: { actorId: admin, action: "PHOTOGRAPHER_PROVISIONED" } }), 0);
    await Promise.all([db.$disconnect(), concurrent.$disconnect()]);
  }
});
