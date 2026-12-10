/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac, randomUUID } = require("node:crypto");
const path = require("node:path");
const jiti = require("jiti")(__filename, { alias: { "@": path.resolve(__dirname, "../src") } });
const {
  canViewGallery, createGallerySession, galleryCookieName, galleryCookieOptions, validGalleryPassword,
} = jiti("../src/lib/gallery-access");
const { galleryRequestSource, reserveGalleryPasswordAttempt } = jiti("../src/lib/gallery-password-attempts");

const previousSecret = process.env.NEXTAUTH_SECRET;
process.env.NEXTAUTH_SECRET = randomUUID();
after(() => {
  if (previousSecret === undefined) delete process.env.NEXTAUTH_SECRET;
  else process.env.NEXTAUTH_SECRET = previousSecret;
});

const now = Date.parse("2026-12-08T10:00:00Z");
const ready = {
  publicId: "test-gallery-one", eventStatus: "PUBLISHED", isBlocked: false, expiryDate: null,
  photographerStatus: "ACTIVE", isPasswordProtected: true, galleryAccessRevision: 7,
};

test("passwords respect minimum length, Unicode and the bcrypt byte ceiling", () => {
  for (const password of ["1234567890", "अ".repeat(24), "🎞".repeat(18)]) assert.ok(validGalleryPassword(password));
  for (const password of ["123456789", " ".repeat(12), "123456789\u0000", "123456789\ud800", "अ".repeat(25), "🎞".repeat(19), null]) {
    assert.equal(validGalleryPassword(password), false);
  }
});

test("a session is bound to gallery, revision and expiry, and tampering fails closed", () => {
  const token = createGallerySession(ready, now);
  assert.equal(token.maxAge, 86400);
  assert.ok(canViewGallery(ready, token.value, now));
  assert.equal(canViewGallery(ready, token.value, now + 86_400_000), false);
  assert.equal(canViewGallery({ ...ready, publicId: "test-gallery-two" }, token.value, now), false);
  assert.equal(canViewGallery({ ...ready, galleryAccessRevision: 8 }, token.value, now), false);
  assert.equal(canViewGallery(ready, token.value.replace(/\.[\w-]+$/, `.${"A".repeat(43)}`), now), false);
  assert.equal(canViewGallery(ready, "invalid credential", now), false);
  assert.equal(canViewGallery(ready, undefined, now), false);
  const expiring = { ...ready, expiryDate: new Date(now + 90_000) };
  assert.equal(createGallerySession(expiring, now).maxAge, 90);
  assert.equal(canViewGallery(expiring, token.value, now + 90_000), false);
});

test("publication, blocking and account status apply to both access modes", () => {
  const token = createGallerySession(ready, now).value;
  for (const state of [{ isBlocked: true }, { eventStatus: "DRAFT" }, { photographerStatus: "SUSPENDED" }, { expiryDate: new Date(now) }]) {
    assert.equal(canViewGallery({ ...ready, ...state }, token, now), false);
    assert.equal(canViewGallery({ ...ready, ...state, isPasswordProtected: false }, undefined, now), false);
  }
  assert.ok(canViewGallery({ ...ready, isPasswordProtected: false }, undefined, now));
  assert.equal(createGallerySession({ ...ready, isPasswordProtected: false }, now), null);
});

test("production cookies are Secure, HttpOnly and host-only; sources ignore generic headers", () => {
  const env = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    assert.match(galleryCookieName(ready.publicId), /^__Host-gallery-access-/);
    assert.deepEqual(galleryCookieOptions(120), { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 120 });
  } finally {
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
  }

  const vercel = { VERCEL: "1" };
  const request = (value) => new Headers({ "x-vercel-forwarded-for": value });
  assert.equal(galleryRequestSource(new Headers({ "x-forwarded-for": "192.0.2.4" }), "gallery.example", vercel), null);
  assert.equal(galleryRequestSource(request("192.0.2.4, 198.51.100.1"), "gallery.example", vercel), null);
  assert.equal(galleryRequestSource(request("::FFFF:192.0.2.4"), "gallery.example", vercel), "192.0.2.4");
  assert.equal(galleryRequestSource(request("2001:db8:42:10::3"), "gallery.example", vercel),
    galleryRequestSource(request("2001:db8:42:10:fe:0:0:ff"), "gallery.example", vercel));
  assert.equal(galleryRequestSource(request("192.0.2.4"), "localhost", { NODE_ENV: "development" }), "loopback");
  assert.equal(galleryRequestSource(request("192.0.2.4"), "localhost", { NODE_ENV: "production" }), null);
});

test("PostgreSQL bounds concurrent attempts, separates sources, and resets an expired window", {
  skip: process.env.GALLERY_RUN_DEV_DB_TESTS !== "1",
}, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
  assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
  const { prisma } = jiti("../src/lib/db");
  const secret = randomUUID();
  const source = `test-${randomUUID()}`;
  const gallery = `test-${randomUUID()}`;
  const key = (scope, identity) => createHmac("sha256", secret).update(`gallery-rate:v1:${scope}:${identity}`).digest("hex");
  const keys = [key("source", source), key(`gallery:${gallery}`, source), key("source", "second"), key(`gallery:${gallery}`, "second")];
  const otherKeys = [];
  try {
    const allowed = await Promise.all(Array.from({length: 9}, () => reserveGalleryPasswordAttempt(gallery, source, secret)));
    assert.equal(allowed.filter(Boolean).length, 6);
    assert.ok(await reserveGalleryPasswordAttempt(gallery, "second", secret));
    await prisma.galleryPasswordAttempt.update({ where: { key: keys[1] }, data: { resetAt: new Date(0) } });
    assert.ok(await reserveGalleryPasswordAttempt(gallery, source, secret));

    await prisma.galleryPasswordAttempt.update({ where: { key: keys[0] }, data: { attempts: 29 } });
    const another = `test-${randomUUID()}`;
    const blocked = `test-${randomUUID()}`;
    otherKeys.push(key(`gallery:${another}`, source), key(`gallery:${blocked}`, source));
    assert.ok(await reserveGalleryPasswordAttempt(another, source, secret));
    assert.equal(await reserveGalleryPasswordAttempt(blocked, source, secret), false);
    assert.equal(await prisma.galleryPasswordAttempt.count({ where: { key: otherKeys[1] } }), 0);
  } finally {
    await prisma.galleryPasswordAttempt.deleteMany({ where: { key: { in: [...keys, ...otherKeys] } } });
    await prisma.$disconnect();
  }
});
