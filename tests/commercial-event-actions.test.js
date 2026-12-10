/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { harness } = require("./helpers/processing-loader.cjs");

const eventId = "11111111-1111-4111-8111-111111111111";
const accountId = "22222222-2222-4222-8222-222222222222";
const publicId = "fixture-gallery";
const notFound = new Error("not found");
const redirected = new Error("redirected");

function fixture({ ownerStatus = "ACTIVE", event = {}, ready = false } = {}) {
  const updates = [];
  const queries = [];
  const revalidated = [];
  const tx = {
    $queryRaw: async (parts, ...args) => {
      queries.push({ sql: parts.join("?"), args });
      assert.match(parts.join("?"), /FOR UPDATE/);
      if (queries.length === 1) {
        assert.match(parts.join("?"), /FROM "Photographer"/);
        assert.deepEqual(args, [accountId]);
        return [{ status: ownerStatus }];
      }
      assert.match(parts.join("?"), /FROM "Event"/);
      return event && (args.length === 1 || !event.photographerId || event.photographerId === args[1])
        ? [{ photographerId: accountId, publicId, isBlocked: false, ...event }]
        : [];
    },
    photo: { findFirst: async ({ where }) => {
      assert.equal(where.eventId, eventId);
      assert.equal(where.status, "READY");
      return ready ? { id: "ready-photo" } : null;
    } },
    event: { update: async ({ where, data }) => {
      assert.equal(where.id, eventId);
      updates.push(data);
      return { status: data.status, publicId };
    } },
  };
  const { load } = harness({
    "src/lib/db.ts": { prisma: { $transaction: (run) => run(tx) } },
    "src/lib/auth-guards.ts": { requireActivePhotographer: async () => ({ id: accountId }) },
    "@aws-sdk/s3-request-presigner": {},
    bcryptjs: { hash: async () => "$2b$12$" + "A".repeat(53) },
    "next/cache": { revalidatePath: (path) => revalidated.push(path) },
    "next/navigation": { notFound: () => { throw notFound; }, redirect: (path) => {
      assert.equal(path, `/dashboard/events/${eventId}`);
      throw redirected;
    } },
    crypto: require("node:crypto"),
  });
  return { load, updates, queries, revalidated };
}

function details(expiryDate = "") {
  const form = new FormData();
  form.set("name", " Wedding reception ");
  form.set("clientName", " The couple ");
  form.set("date", "2026-12-06");
  form.set("expiryDate", expiryDate);
  return form;
}

test("publish needs a ready photo and an unexpired event; unpublish works after expiry", async () => {
  const empty = fixture();
  const expired = fixture({ event: { expiryDate: new Date("2020-01-01") }, ready: true });
  const actions = (state) => state.load("src/app/dashboard/events/[id]/actions.ts");
  assert.equal((await actions(empty).togglePublishEvent(eventId, "PUBLISHED")).success, false);
  assert.equal((await actions(expired).togglePublishEvent(eventId, "PUBLISHED")).success, false);
  assert.equal(empty.updates.length + expired.updates.length, 0);
  const expiredPublished = fixture({ event: { expiryDate: new Date("2020-01-01") } });
  assert.equal((await actions(expiredPublished).togglePublishEvent(eventId, "DRAFT")).status, "DRAFT");
  assert.equal(expiredPublished.updates[0].galleryAccessRevision.increment, 1);
  assert.equal((await actions(fixture({ ready: true })).togglePublishEvent(eventId, "PUBLISHED")).status, "PUBLISHED");
});

test("access changes require valid credentials or explicit removal and advance the revision", async () => {
  const baseline = { date: new Date("2026-12-06"), expiryDate: null, isPasswordProtected: true };
  const refused = fixture({ event: baseline });
  const fields = details();
  fields.set("galleryAccessMode", "link");
  const edit = (state, form) => state.load("src/app/dashboard/events/actions.ts").updateEventDetails(eventId, form);
  assert.match((await edit(refused, fields)).error, /Confirm/);
  assert.equal(refused.updates.length, 0);

  const removed = fixture({ event: baseline });
  fields.set("confirmGalleryLinkAccess", "yes");
  await assert.rejects(edit(removed, fields), redirected);
  assert.equal(removed.updates[0].galleryPasswordHash, null);
  assert.equal(removed.updates[0].galleryAccessRevision.increment, 1);

  const changed = fixture({ event: baseline });
  fields.set("galleryAccessMode", "password");
  fields.set("galleryPassword", "too short");
  assert.match((await edit(changed, fields)).error, /10 characters/);
  fields.set("galleryPassword", "a synthetic password");
  await assert.rejects(edit(changed, fields), redirected);
  assert.match(changed.updates[0].galleryPasswordHash, /^\$2b\$12\$/);
  assert.equal(changed.updates[0].galleryAccessRevision.increment, 1);
});

test("editing locks the photographer and owned event, preserves legacy timestamps and keeps the public link", async () => {
  const date = new Date("2026-12-06T15:00:00Z");
  const expiryDate = new Date("2030-06-29T10:45:00Z");
  const state = fixture({ event: { date, expiryDate } });
  const { updateEventDetails } = state.load("src/app/dashboard/events/actions.ts");
  await assert.rejects(updateEventDetails(eventId, details("2030-06-29")), redirected);
  assert.deepEqual(state.queries[1].args, [eventId, accountId]);
  assert.match(state.queries[1].sql, /"photographerId" = \?/);
  assert.equal(state.updates[0].name, "Wedding reception");
  assert.equal(state.updates[0].date, date);
  assert.equal(state.updates[0].expiryDate, expiryDate);
  assert.equal("publicId" in state.updates[0], false);
  assert.ok(state.revalidated.includes(`/gallery/${publicId}`));
});

test("editing refuses blocked, other-owner and newly suspended events and rejects invalid dates", async () => {
  for (const fields of [{ event: { isBlocked: true } }, { event: { photographerId: "other" } }, { ownerStatus: "SUSPENDED" }]) {
    const state = fixture(fields);
    const { updateEventDetails } = state.load("src/app/dashboard/events/actions.ts");
    await assert.rejects(updateEventDetails(eventId, details()), fields.ownerStatus ? /suspended/ : notFound);
    assert.equal(state.updates.length, 0);
  }
  const state = fixture();
  await assert.rejects(state.load("src/app/dashboard/events/actions.ts").updateEventDetails(eventId, details("2030-02-31")), /valid date/);
  assert.equal(state.queries.length, 0);
});
