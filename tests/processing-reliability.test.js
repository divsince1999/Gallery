/* eslint-disable @typescript-eslint/no-require-imports */
// Offline only: production TS is evaluated with explicit module doubles. Unknown
// imports, network calls, and attempts to import the real DB/R2 clients fail closed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Prisma } = require("@prisma/client"); // SQL builder only; no client is constructed.
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";
const CONTEXT = { photoId: PHOTO, eventId: EVENT, photographerId: OWNER,
  originalKey: "events/original", claimedAttempt: 4, leaseExpiresAt: new Date(Date.now() + 300000) };
const FINAL = { webKey: "web_a4", thumbKey: "thumb_a4", width: 6000, height: 4000,
  originalBytes: 100, webBytes: 20, thumbBytes: 5 };
const { harness, forbidden } = require("./helpers/processing-loader.cjs");


function sqlOf(args) {
  const query = args[0]?.raw ? Prisma.sql(args[0], ...args.slice(1)) : args[0];
  return { text: query.sql.replace(/\s+/g, " ").trim(), values: query.values };
}
function scriptDb(steps, target = { id: PHOTO, eventId: EVENT, event: {
  photographerId: OWNER, photographer: { status: "ACTIVE" }, isBlocked: false,
} }) {
  const calls = [];
  const db = { photo: { findUnique: async () => target } };
  async function query(...args) {
    const sql = sqlOf(args);
    calls.push(sql);
    const step = steps.shift();
    assert.ok(step, `Unexpected SQL: ${sql.text}`);
    assert.match(sql.text, step[0]);
    return typeof step[1] === "function" ? step[1](sql) : step[1];
  }
  db.$queryRaw = db.$executeRaw = query;
  db.$transaction = async (fn, options) => { calls.push({ transaction: options }); return fn(db); };
  return { db, calls, done: () => assert.equal(steps.length, 0, "All SQL expectations consumed") };
}
const locks = () => [
  [/FROM "Photographer" .*FOR UPDATE/, [{ id: OWNER, status: "ACTIVE" }]],
  [/FROM "Event" .*FOR UPDATE/, [{ id: EVENT, photographerId: OWNER, isBlocked: false }]],
];
const core = (db) => harness({ "src/lib/db.ts": { prisma: db } }).load("src/lib/processing.ts");
const claimTarget = { eventId: EVENT, photographerId: OWNER, photographerStatus: "ACTIVE", isBlocked: false };
const claimPreflight = (target = claimTarget) => [/^SELECT p\."eventId".*WHERE p\."id" = \?$/, (sql) => {
  assert.deepEqual(sql.values, [PHOTO]);
  assert.match(sql.text, /JOIN "Event" e ON e\."id" = p\."eventId" JOIN "Photographer" ph ON ph\."id" = e\."photographerId"/);
  assert.doesNotMatch(sql.text, /FOR UPDATE|originalKey|fileSize/);
  return target ? [target] : [];
}];
function claimDb(steps, target) {
  const script = scriptDb([claimPreflight(target), ...steps]);
  script.db.photo.findUnique = forbidden;
  return script;
}
function assertClaimWork(script, statements, locksHeld) {
  script.done();
  assert.equal(script.calls.filter((call) => !call.transaction).length, statements);
  assert.equal(script.calls.filter((call) => call.transaction).length, Number(locksHeld > 0));
  assert.equal(script.calls.filter((call) => call.text?.includes("FOR UPDATE")).length, locksHeld);
}

test("retry metadata: monotonic cycles, exhausted boundaries, and manual retry reset position", () => {
  const { retryDetails } = harness().load("src/lib/processing-policy.ts");
  for (const attempt of [3, 6, 9]) {
    const retry = retryDetails({ status: "FAILED", processingAttempts: attempt, updatedAt: new Date(0), processingLeaseExpiresAt: null });
    assert.equal(retry.exhausted, true); assert.equal(retry.canManualRetry, true);
    assert.equal(retry.eligible, false); assert.equal(retry.cyclePosition, 3);
    assert.equal(retry.cycle, attempt / 3);
    const reset = retryDetails({ status: "UPLOADED", processingAttempts: attempt, updatedAt: new Date(0), processingLeaseExpiresAt: null });
    assert.equal(reset.cycle, attempt / 3 + 1); assert.equal(reset.cyclePosition, 0); assert.equal(reset.eligible, true);
  }
});
for (const [attempt, delay] of [[1, 15000], [2, 60000], [4, 15000], [5, 60000]]) {
  test(`FAILED attempt ${attempt}: backoff boundary at ${delay}ms`, () => {
    const { retryDetails } = harness().load("src/lib/processing-policy.ts");
    const photo = { status: "FAILED", processingAttempts: attempt, updatedAt: new Date(100000), processingLeaseExpiresAt: null };
    assert.equal(retryDetails(photo, 100000 + delay - 1).eligible, false);
    assert.equal(retryDetails(photo, 100000 + delay).backoffEligible, true);
    assert.equal(retryDetails(photo, 100000 + delay).canManualRetry, false);
  });
}
test("crashed PROCESSING eligibility uses the lease rather than updatedAt", () => {
  const { retryDetails } = harness().load("src/lib/processing-policy.ts");
  const photo = { status: "PROCESSING", processingAttempts: 4, updatedAt: new Date(999999), processingLeaseExpiresAt: new Date(10) };
  assert.equal(retryDetails(photo, 10).eligible, true);
  assert.equal(retryDetails({ ...photo, processingAttempts: 6 }, 10).terminalRecoveryPending, true);
  assert.equal(retryDetails({ ...photo, processingLeaseExpiresAt: null }, 10).eligible, false);
  assert.equal(retryDetails({ ...photo, processingLeaseExpiresAt: new Date(11) }, 10).eligible, false);
});
test("claim locks photographer then event; authoritative cap refuses without increment", async () => {
  const s = claimDb([...locks(), [/UPDATE "Photo"/, 0], [/COUNT\(\*\)/, [{ count: 2 }]]]);
  const result = await core(s.db).claimPhotoProcessing(PHOTO, OWNER, s.db);
  assert.equal(result.claimed, false); assert.equal(result.code, "concurrency-limit"); s.done();
  assert.equal(s.calls.some((q) => q.text?.includes('+ 1')), false);
  assertClaimWork(s, 5, 2);
});
test("expired attempt 4 can claim token 5 using the common eligibility fragment", async () => {
  const s = claimDb([...locks(), [/UPDATE "Photo"/, 0], [/COUNT\(\*\)/, [{ count: 1 }]],
    [/UPDATE "Photo" p/, [{ id: PHOTO, eventId: EVENT, originalKey: "key", processingAttempts: 5, processingLeaseExpiresAt: new Date(300000) }]]]);
  const h = harness({ "src/lib/db.ts": { prisma: s.db } });
  const result = await h.load("src/lib/processing.ts").claimPhotoProcessing(PHOTO, OWNER, s.db);
  assert.equal(result.context.claimedAttempt, 5); s.done();
  const shared = h.load("src/lib/processing-policy.ts").processingEligibility().sql.replace(/\s+/g, " ").trim();
  assert.ok(s.calls.at(-1).text.includes(shared));
  assert.match(s.calls.at(-1).text, /"processingAttempts" \+ 1/);
  assert.doesNotMatch(s.calls.at(-1).text, /"processingAttempts" < 3/);
  assertClaimWork(s, 6, 2);
});
test("expired attempt 6 is swept before count/claim; does not increment", async () => {
  const s = claimDb([...locks(), [/UPDATE "Photo"/, 1]]);
  const result = await core(s.db).claimPhotoProcessing(PHOTO, OWNER, s.db);
  assert.equal(result.code, "terminal-sweep"); s.done();
  assert.match(s.calls.at(-1).text, /"processingAttempts" % 3 = 0/);
  assert.match(s.calls.at(-1).text, /"processingLeaseExpiresAt" <= CURRENT_TIMESTAMP/);
  assert.doesNotMatch(s.calls.at(-1).text, /\+ 1/);
  const common = harness().load("src/lib/processing-policy.ts").terminalLeaseExpired().sql.replace(/\s+/g, " ").trim();
  assert.ok(s.calls.at(-1).text.includes(common));
  assertClaimWork(s, 4, 2);
});
test("a moved photo or lost claim race returns a distinct outcome and makes no secondary claim", async () => {
  const s = claimDb([...locks(), [/UPDATE "Photo"/, 0], [/COUNT\(\*\)/, [{ count: 0 }]], [/UPDATE "Photo" p/, (sql) => {
    assert.match(sql.text, /p\."id" = \? AND p\."eventId" = \?/);
    assert.deepEqual(sql.values, [PHOTO, EVENT]);
    return [];
  }]]);
  const result = await core(s.db).claimPhotoProcessing(PHOTO, OWNER, s.db);
  assert.equal(result.code, "lost-race");
  assertClaimWork(s, 6, 2);
});
for (const [label, target, pattern] of [
  ["missing photo", null, /Unauthorized/],
  ["wrong owner", { ...claimTarget, photographerId: "other" }, /Unauthorized/],
  ["suspended", { ...claimTarget, photographerStatus: "SUSPENDED" }, /suspended/],
  ["blocked", { ...claimTarget, isBlocked: true }, /blocked/],
]) {
  test(`claim rejects ${label} before mutating`, async () => {
    const s = claimDb([], target);
    await assert.rejects(core(s.db).claimPhotoProcessing(PHOTO, OWNER, s.db), pattern);
    assertClaimWork(s, 1, 0);
  });
}
test("claim rechecks suspension, blocking and ownership after the preflight", async () => {
  const [account, event] = locks();
  for (const [steps, error] of [
    [[[account[0], [{ id: OWNER, status: "SUSPENDED" }]]], /suspended/],
    [[account, [event[0], [{ id: EVENT, photographerId: OWNER, isBlocked: true }]]], /blocked/],
    [[account, [event[0], [{ id: EVENT, photographerId: "other", isBlocked: false }]]], /ownership/],
  ]) {
    const s = claimDb(steps);
    await assert.rejects(core(s.db).claimPhotoProcessing(PHOTO, OWNER, s.db), error);
    assertClaimWork(s, steps.length + 1, steps.length);
  }
});
test("claim preflight failure retains sanitized database diagnostics and opens no transaction", async () => {
  const failure = new Prisma.PrismaClientKnownRequestError("postgresql://private.invalid/secret private.jpg", {
    code: "P2024", clientVersion: "5.22.0",
  });
  const s = scriptDb([[/^SELECT p\."eventId"/, () => { throw failure; }]]);
  const h = harness({ "src/lib/db.ts": { prisma: s.db } });
  await assert.rejects(h.load("src/lib/processing.ts").claimPhotoProcessing(PHOTO, OWNER, s.db), (error) => error === failure);
  assertClaimWork(s, 1, 0);
  const [line] = h.logs[0];
  const { source, stage, prismaCode } = JSON.parse(line);
  assert.deepEqual({ source, stage, prismaCode }, { source: "processing-claim", stage: "read_photo_event", prismaCode: "P2024" });
  assert.doesNotMatch(line, /private|postgresql/);
});
test("claim uses the locked update's current original key and still rejects a missing key", async () => {
  for (const originalKey of ["current-original", null]) {
    const s = claimDb([...locks(), [/UPDATE "Photo"/, 0], [/COUNT\(\*\)/, [{ count: 0 }]], [/RETURNING/, [{
      id: PHOTO, eventId: EVENT, originalKey, processingAttempts: 1, processingLeaseExpiresAt: new Date(300000),
    }]]]);
    const result = core(s.db).claimPhotoProcessing(PHOTO, OWNER, s.db);
    if (originalKey) assert.equal((await result).context.originalKey, originalKey);
    else await assert.rejects(result, /Missing originalKey/);
    assertClaimWork(s, 6, 2);
  }
});
test("two concurrent claim callers use the same parent locks and only one obtains a token", async () => {
  let attempt = 0;
  const transactionSteps = () => [...locks(), [/UPDATE "Photo"/, 0],
    [/COUNT\(\*\)/, () => [{ count: attempt }]], [/RETURNING/, () => {
      if (attempt) return [];
      return [{ id: PHOTO, eventId: EVENT, originalKey: "key", processingAttempts: ++attempt, processingLeaseExpiresAt: new Date(300000) }];
    }]];
  const s = scriptDb([claimPreflight(), claimPreflight(), ...transactionSteps(), ...transactionSteps()]);
  const transaction = s.db.$transaction;
  let tail = Promise.resolve();
  s.db.$transaction = (...args) => {
    const next = tail.then(() => transaction(...args));
    tail = next.catch(() => {});
    return next;
  };
  const worker = core(s.db);
  const outcomes = await Promise.all([worker.claimPhotoProcessing(PHOTO, OWNER, s.db), worker.claimPhotoProcessing(PHOTO, OWNER, s.db)]);
  assert.equal(outcomes[0].context.claimedAttempt, 1);
  assert.equal(outcomes[1].code, "lost-race");
  assert.equal(attempt, 1);
  assert.equal(s.calls.filter((call) => call.transaction).length, 2);
  assert.equal(s.calls.filter((call) => call.text?.includes("FOR UPDATE")).length, 4);
  assert.equal(s.calls.filter((call) => !call.transaction).length, 12);
  s.done();
});
for (const operation of ["renewProcessingLease", "finalizePhotoProcessing", "markProcessingFailed"]) {
  test(`${operation}: stale token or expired lease leaves state/counters untouched`, async () => {
    const s = scriptDb([...(operation === "markProcessingFailed" ? [] : locks()), [/UPDATE "Photo"/, 0]]);
    const fn = core(s.db)[operation];
    const result = operation === "renewProcessingLease" ? await fn(CONTEXT, s.db) : await fn(CONTEXT, operation === "markProcessingFailed" ? "safe failure" : FINAL, s.db);
    assert.equal(result, operation === "markProcessingFailed" ? 0 : false); s.done();
    const sql = s.calls.at(-1);
    assert.match(sql.text, /"processingAttempts" = \?/); assert.ok(sql.values.includes(4));
    assert.match(sql.text, /"processingLeaseExpiresAt" > CURRENT_TIMESTAMP/);
    assert.match(sql.text, /"status" = 'PROCESSING'/);
    assert.equal(s.calls.some((q) => q.text?.startsWith('UPDATE "Event"')), false);
  });
}
test("accepted finalization performs READY-only aggregate reconciliation within the same transaction", async () => {
  const s = scriptDb([...locks(), [/UPDATE "Photo"/, 1], [/UPDATE "Event"/, [{ photoCount: 2, storageBytes: 125n }]]]);
  assert.equal(await core(s.db).finalizePhotoProcessing(CONTEXT, FINAL, s.db), true); s.done();
  const sql = s.calls.at(-1).text;
  assert.match(sql, /COUNT\(\*\)::integer/); assert.match(sql, /SUM\(COALESCE\(p\."originalSizeBytes", 0\)/);
  assert.match(sql, /COALESCE\(p\."webSizeBytes", 0\)/); assert.match(sql, /COALESCE\(p\."thumbSizeBytes", 0\)/);
  assert.equal((sql.match(/p\."status" = 'READY'/g) || []).length, 2);
  assert.match(sql, /, 0\)::bigint/); assert.doesNotMatch(sql, /"photoCount" \+|"storageBytes" \+/);
  assert.equal(s.calls.filter((c) => c.transaction).length, 1);
});
test("counter read rechecks ownership under lock; no counter write for another photographer", async () => {
  const s = scriptDb([[/FROM "Event" .*FOR UPDATE/, [{ photographerId: "other" }]]]);
  const h = harness({ "src/lib/db.ts": { prisma: s.db } });
  assert.equal(await h.load("src/lib/event-counters.ts").reconcileEventCountersForRead(EVENT, OWNER), null); s.done();
});
test("owner counter comparison includes only READY sizes and treats missing derivative sizes as zero", () => {
  const db = { $transaction: forbidden };
  const { matchesReadyPhotoCounters } = harness({ "src/lib/db.ts": { prisma: db } }).load("src/lib/event-counters.ts");
  const photos = [
    { status: "READY", originalSizeBytes: 100n, webSizeBytes: 20n, thumbSizeBytes: 5n },
    { status: "READY", originalSizeBytes: 75n, webSizeBytes: null, thumbSizeBytes: null },
    { status: "PROCESSING", originalSizeBytes: 200n, webSizeBytes: null, thumbSizeBytes: null },
  ];
  assert.equal(matchesReadyPhotoCounters({ photoCount: 2, storageBytes: 200n }, photos), true);
  assert.equal(matchesReadyPhotoCounters({ photoCount: 1, storageBytes: 200n }, photos), false);
  assert.equal(matchesReadyPhotoCounters({ photoCount: 2, storageBytes: 199n }, photos), false);
});
test("owner counter repair locks and rechecks before repairing a historical discrepancy", async () => {
  const current = { photoCount: 1, storageBytes: 125n };
  const s = scriptDb([
    [/FROM "Event" .*FOR UPDATE/, [{ photographerId: OWNER, photoCount: 2, storageBytes: 200n }]],
    [/FROM "Photo" p WHERE p\."eventId" = \? AND p\."status" = 'READY'/, [current]],
    [/UPDATE "Event" SET "photoCount" = \?, "storageBytes" = \?/, [current]],
  ]);
  const { repairOwnerEventCounters } = harness({ "src/lib/db.ts": { prisma: s.db } }).load("src/lib/event-counters.ts");
  assert.deepEqual(await repairOwnerEventCounters(EVENT, OWNER), current);
  assert.deepEqual(s.calls.slice(1).map(({ values }) => values), [[EVENT], [EVENT], [1, 125n, EVENT]]);
  s.done();
});
test("owner counter repair avoids an UPDATE if already repaired and avoids aggregation after an ownership change", async () => {
  const current = { photoCount: 1, storageBytes: 125n };
  for (const owner of [OWNER, "other"]) {
    const s = scriptDb([
      [/FROM "Event" .*FOR UPDATE/, [{ photographerId: owner, ...current }]],
      ...(owner === OWNER ? [[/FROM "Photo".*'READY'/, [current]]] : []),
    ]);
    const { repairOwnerEventCounters } = harness({ "src/lib/db.ts": { prisma: s.db } }).load("src/lib/event-counters.ts");
    assert.deepEqual(await repairOwnerEventCounters(EVENT, OWNER), owner === OWNER ? current : null);
    assert.equal(s.calls.some((q) => q.text?.startsWith('UPDATE "Event"')), false);
    s.done();
  }
});
test("concurrent finalization callers reconcile both READY photos through the same event lock", async () => {
  const secondPhoto = "55555555-5555-4555-8555-555555555555";
  const ready = new Map();
  const totals = [];
  const s = scriptDb([PHOTO, secondPhoto].flatMap((photoId) => [
    ...locks(),
    [/UPDATE "Photo"/, ({ values }) => {
      assert.ok(values.includes(photoId));
      ready.set(photoId, BigInt(values[4]) + BigInt(values[5]) + BigInt(values[6]));
      return 1;
    }],
    [/UPDATE "Event"/, ({ values }) => {
      assert.deepEqual(values, [EVENT]);
      const snapshot = { photoCount: ready.size, storageBytes: [...ready.values()].reduce((a, b) => a + b, 0n) };
      totals.push(snapshot);
      return [snapshot];
    }],
  ]));
  // Simulate transaction serialization and assert both callers use the shared lock protocol.
  let tail = Promise.resolve();
  const transaction = s.db.$transaction;
  s.db.$transaction = (...args) => {
    const running = tail.then(() => transaction(...args));
    tail = running.catch(() => {});
    return running;
  };
  const { finalizePhotoProcessing } = core(s.db);
  assert.deepEqual(await Promise.all([
    finalizePhotoProcessing(CONTEXT, FINAL, s.db),
    finalizePhotoProcessing({ ...CONTEXT, photoId: secondPhoto }, { ...FINAL, originalBytes: 75 }, s.db),
  ]), [true, true]);
  assert.deepEqual(totals, [{ photoCount: 1, storageBytes: 125n }, { photoCount: 2, storageBytes: 225n }]);
  assert.equal(s.calls.filter((c) => c.transaction).length, 2);
  s.done();
});
for (const count of [0, 1]) {
  test(`manual retry conditional update count ${count}: preserves attempts/keys and never calls storage`, async () => {
    const s = scriptDb([...locks(), [/UPDATE "Photo"/, count]]);
    const result = await core(s.db).retryExhaustedPhoto(PHOTO, OWNER, s.db);
    assert.equal(result.retried, count === 1); s.done();
    const sql = s.calls.at(-1).text;
    assert.match(sql, /"status" = 'FAILED' AND "processingAttempts" >= 3 AND "processingAttempts" % 3 = 0/);
    const setClause = sql.split("WHERE")[0];
    assert.match(setClause, /"status" = 'UPLOADED'/); assert.match(setClause, /"processingError" = NULL/);
    assert.doesNotMatch(setClause, /"processingAttempts"|"originalKey"|"webKey"|"thumbKey"/);
  });
}
test("manual retry rejects other-owner, blocked and suspended records under locks", async () => {
  for (const [responses, error] of [
    [[[{ status: "ACTIVE" }], [{ photographerId: "other", isBlocked: false }]], /ownership/],
    [[[{ status: "ACTIVE" }], [{ photographerId: OWNER, isBlocked: true }]], /blocked/],
    [[[{ status: "SUSPENDED" }]], /suspended/],
  ]) {
    const s = scriptDb(responses.map((response, index) => [index ? /FROM "Event"/ : /FROM "Photographer"/, response]));
    await assert.rejects(core(s.db).retryExhaustedPhoto(PHOTO, OWNER, s.db), error); s.done();
  }
});

const candidate = { id: PHOTO, eventId: EVENT, photographerId: OWNER };
for (const outcome of ["empty", "lost-race", "concurrency-limit", "terminal-sweep", "ready", "failed", "interrupted"]) {
  test(`one-photo pass ${outcome}: exact claim/process/continuation counts`, async () => {
    let selections = 0, claims = 0, processed = 0, dispatched = 0;
    const db = { $queryRaw: async () => { selections++; return outcome === "empty" ? [] : [candidate]; } };
    const h = harness();
    const deps = { db, now: () => 1000,
      claim: async (id, owner) => { claims++; assert.equal(id, PHOTO); assert.equal(owner, OWNER);
        return ["lost-race", "concurrency-limit", "terminal-sweep"].includes(outcome) ? { claimed: false, code: outcome } : { claimed: true, context: CONTEXT }; },
      process: async (context) => { processed++; assert.equal(context, CONTEXT);
        if (outcome === "interrupted") throw new Error("injected"); return { success: outcome === "ready" }; },
      dispatch: async (id) => { dispatched++; assert.equal(id, EVENT); return { accepted: true }; } };
    const result = await h.load("src/lib/processing-worker.ts").runProcessingPass(undefined, 1000, deps);
    assert.equal(result.outcome, outcome);
    const continues = ["terminal-sweep", "ready", "failed", "interrupted"].includes(outcome);
    assert.equal(claims, outcome === "empty" ? 0 : 1);
    assert.equal(processed, ["ready", "failed", "interrupted"].includes(outcome) ? 1 : 0);
    assert.equal(dispatched, continues ? 1 : 0); assert.equal(selections, continues ? 2 : 1);
  });
}
test("pass with no remaining eligible row makes no continuation; late selection makes no claim", async () => {
  for (const elapsed of [0, 5001]) {
    let queries = 0, claims = 0;
    const deps = { db: { $queryRaw: async () => ++queries === 1 ? [candidate] : [] }, now: () => elapsed,
      claim: async () => { claims++; return { claimed: true, context: CONTEXT }; },
      process: async () => ({ success: true }), dispatch: forbidden };
    const result = await harness().load("src/lib/processing-worker.ts").runProcessingPass(EVENT, 0, deps);
    assert.equal(claims, elapsed ? 0 : 1); assert.equal(result.outcome, elapsed ? "selection-budget-exceeded" : "ready");
  }
});
test("candidate SQL: shared eligibility, database-derived owner, active/unblocked, live cap, deterministic order and bound hint", async () => {
  const s = scriptDb([[/SELECT p\."id"/, []]]);
  const h = harness(); await h.load("src/lib/processing-worker.ts").findProcessingCandidate(EVENT, s.db); s.done();
  const sql = s.calls[0];
  assert.match(sql.text, /e\."photographerId"/); assert.match(sql.text, /ph\."status" = 'ACTIVE' AND e\."isBlocked" = false/);
  assert.match(sql.text, /live\."processingLeaseExpiresAt" > CURRENT_TIMESTAMP\) < 2/);
  assert.match(sql.text, /ORDER BY p\."createdAt" ASC, p\."id" ASC LIMIT 1/);
  assert.ok(sql.values.includes(EVENT));
  assert.ok(sql.text.includes(h.load("src/lib/processing-policy.ts").processingEligibility().sql.replace(/\s+/g, " ").trim()));
});

test("tick constant-time bearer verification rejects missing config, malformed and wrong tokens", () => {
  const { authenticateProcessingTick } = harness().load("src/lib/processing-dispatch.ts");
  assert.equal(authenticateProcessingTick("Bearer offline-secret", "offline-secret"), true);
  for (const [header, secret] of [[null, "x"], ["Bearer x", undefined], ["Bearer x", ""], ["x", "x"], ["Bearer wrong", "x"], ["x".repeat(4097), "x"]]) {
    assert.equal(authenticateProcessingTick(header, secret), false);
  }
});
test("tick returns 202 before pass; authentication and invalid hints schedule nothing", async () => {
  for (const [secret, header, query, expected] of [["s", "Bearer s", "", 202], ["s", "Bearer s", `?eventId=${EVENT}`, 202],
    [undefined, "Bearer s", "", 401], ["s", "Bearer wrong", "", 401], ["s", null, "", 401],
    ["s", "Bearer s", "?eventId=bad", 400], ["s", "Bearer s", `?eventId=${EVENT}&eventId=${EVENT}`, 400]]) {
    const callbacks = []; let passes = 0;
    const h = harness({ "next/server": { NextResponse: Response, after: (fn) => callbacks.push(fn) },
      "src/lib/processing-worker.ts": { runProcessingPass: async (hint) => { passes++; assert.equal(hint, query ? EVENT : undefined); } },
    }, { CRON_SECRET: secret });
    const route = h.load("src/app/api/internal/processing/tick/route.ts");
    const result = await route.GET({ headers: new Headers(header ? { authorization: header } : {}), nextUrl: new URL("https://offline.invalid" + query) });
    assert.equal(result.status, expected); assert.match(result.headers.get("cache-control"), /no-store/);
    assert.equal(passes, 0); assert.equal(route.maxDuration, 60); assert.equal(callbacks.length, expected === 202 ? 1 : 0);
    if (expected === 202) { await callbacks[0](); assert.equal(passes, 1); assert.equal((await result.json()).accepted, true); }
  }
});
test("trusted origin validation rejects redirects/userinfo/paths/query and nonlocal HTTP", () => {
  const { processingOrigin } = harness().load("src/lib/processing-dispatch.ts");
  assert.equal(processingOrigin({ NEXTAUTH_URL: "https://gallery.example" }), "https://gallery.example");
  assert.equal(processingOrigin({ NODE_ENV: "development", PROCESSING_INTERNAL_ORIGIN: "http://localhost:3000" }), "http://localhost:3000");
  for (const origin of ["http://gallery.example", "https://a:b@example.com", "https://example.com/path", "https://example.com/?a=b", "https://example.com/#x", "file:///tmp/x"]) {
    assert.throws(() => processingOrigin({ NODE_ENV: "production", PROCESSING_INTERNAL_ORIGIN: origin }));
  }
});
test("dispatch awaits only 202, bounds acceptance to 3s, and will not follow redirects or leak errors", async () => {
  const h = harness(); const { dispatchProcessingTick } = h.load("src/lib/processing-dispatch.ts");
  for (const status of [202, 200, 302, 401, 500]) {
    let cancelled = false;
    const result = await dispatchProcessingTick(EVENT, { env: { CRON_SECRET: "offline-only", PROCESSING_INTERNAL_ORIGIN: "https://gallery.example" },
      fetch: async (url, options) => {
        assert.equal(url.origin, "https://gallery.example"); assert.equal(url.searchParams.get("eventId"), EVENT);
        assert.equal(options.method, "GET"); assert.equal(options.redirect, "manual"); assert.equal(options.cache, "no-store");
        assert.equal(options.headers.Authorization, "Bearer offline-only"); assert.ok(options.signal);
        return { status, body: { cancel: async () => { cancelled = true; } } };
      } });
    assert.equal(result.accepted, status === 202); assert.equal(cancelled, true);
  }
  assert.equal((await dispatchProcessingTick(EVENT, { env: {}, fetch: forbidden })).accepted, false);
  assert.equal((await dispatchProcessingTick(EVENT, { env: { CRON_SECRET: "offline-only", NEXTAUTH_URL: "https://gallery.example" },
    fetch: async () => { throw new Error("https://credential:secret@example.invalid/?token=secret"); } })).accepted, false);
  assert.doesNotMatch(JSON.stringify(h.logs), /offline-only|credential|token=secret/);
  assert.match(fs.readFileSync(path.join(ROOT, "src/lib/processing-dispatch.ts"), "utf8"), /AbortSignal\.timeout\(3000\)/);
});

test("verifyUpload commits PENDING -> UPLOADED before failed dispatch; duplicate verification sends no tick", async () => {
  for (const changed of [1, 0]) {
    const order = [];
    const photo = { eventId: EVENT, status: changed ? "PENDING" : "UPLOADED", originalKey: "original",
      fileSize: 100n, mimeType: "image/jpeg", processingAttempts: 0, event: { photographerId: OWNER, isBlocked: false } };
    const findUnique = async () => photo;
    const db = { $queryRaw: async () => [photo],
      $transaction: async (fn) => { const result = await fn({ $queryRaw: async (...args) => sqlOf(args).text.includes('FROM "Photographer"')
        ? [{ status: "ACTIVE" }] : [{ id: EVENT, photographerId: OWNER, isBlocked: false }],
        photo: { findUnique, updateMany: async (args) => { assert.equal(args.where.status, "PENDING"); assert.equal(args.data.status, "UPLOADED"); return { count: changed }; } } }); order.push("commit"); return result; } };
    const h = harness({ "src/lib/db.ts": { prisma: db },
      "src/lib/auth-guards.ts": { requireSessionIdentity: async () => ({ id: OWNER, sessionRevision: 0 }), PHOTOGRAPHER_ROLES: ["PHOTOGRAPHER", "ADMIN"] },
      "src/lib/r2.ts": { r2Client: { send: async (command) => { assert.equal(command.kind, "HeadObjectCommand"); order.push("head");
        return { ContentLength: 100, ContentType: "image/jpeg" }; } } },
      "@aws-sdk/s3-request-presigner": {},
      "src/lib/processing-dispatch.ts": { dispatchProcessingTick: async (id) => { assert.equal(id, EVENT); order.push("failed-dispatch"); return { accepted: false }; } },
    });
    assert.equal((await h.load("src/app/dashboard/events/[id]/actions.ts").verifyUpload(PHOTO)).code,
      changed ? "NEWLY_VERIFIED" : "ALREADY_VERIFIED");
    assert.deepEqual(order, changed ? ["head", "commit", "failed-dispatch"] : ["commit"]);
  }
});
test("manual retry action authenticates, validates, calls shared retry and dispatches only on transition", async () => {
  let authorized = false, allowed = false, retries = 0, ticks = 0;
  const h = harness({ "src/lib/auth-guards.ts": { requireActivePhotographer: async () => { if (!authorized) throw new Error("Unauthorized"); return { id: OWNER }; } },
    "src/lib/processing.ts": { retryExhaustedPhoto: async (photo, owner) => { retries++; assert.equal(photo, PHOTO); assert.equal(owner, OWNER); return { retried: allowed, eventId: EVENT }; } },
    "src/lib/processing-dispatch.ts": { dispatchProcessingTick: async () => { ticks++; return { accepted: false }; } },
    "@aws-sdk/s3-request-presigner": {} });
  const action = h.load("src/app/dashboard/events/[id]/actions.ts").retryPhotoProcessing;
  await assert.rejects(action(PHOTO), /Unauthorized/); assert.equal(retries, 0);
  authorized = true; await assert.rejects(action("bad"), /Invalid/); assert.equal(retries, 0);
  await assert.rejects(action(PHOTO), /exhausted/); assert.equal(ticks, 0);
  allowed = true; assert.equal((await action(PHOTO)).success, true); assert.equal(ticks, 1);
});
const STATUS_NOW = 100_000;
const statusPhoto = (status, overrides = {}) => ({
  id: PHOTO, status, fileName: "offline.jpg", processingAttempts: 0, processingLeaseExpiresAt: null,
  updatedAt: new Date(0), processingError: null, eligible: status === "UPLOADED",
  terminalLeaseExpired: false, canCheckUpload: false, ...overrides,
});
const gate = (event = [{ isBlocked: false, needsTerminalSweep: false }]) => [/EXISTS .*FROM "Event" e/, (sql) => {
  assert.deepEqual(sql.values, [EVENT, OWNER]);
  assert.match(sql.text, /CASE WHEN e\."isBlocked" THEN false ELSE EXISTS/);
  assert.match(sql.text, /p\."eventId" = e\."id"/);
  assert.match(sql.text, /WHERE e\."id" = \? AND e\."photographerId" = \?/);
  assert.doesNotMatch(sql.text, /FOR UPDATE/);
  return event;
}];
const photoSnapshot = (rows = []) => [/SELECT p\."id".*"terminalLeaseExpired"/, (sql) => {
  assert.deepEqual(sql.values, [EVENT]);
  assert.match(sql.text, /p\."status" = 'PENDING' AND COALESCE\(p\."originalKey" <> '', false\) AS "canCheckUpload"/);
  assert.match(sql.text, /AS "eligible"/);
  assert.match(sql.text, /FROM "Photo" p WHERE p\."eventId" = \? ORDER BY p\."createdAt" ASC, p\."id" ASC$/);
  assert.doesNotMatch(sql.text, /SELECT \*|, p\."originalKey",|FOR UPDATE/);
  return rows;
}];
const terminalUpdate = (count) => [/^UPDATE "Photo" p /, (sql) => {
  assert.deepEqual(sql.values, [EVENT]);
  assert.match(sql.text, /"status" = 'FAILED'/);
  assert.match(sql.text, /"processingLeaseExpiresAt" = NULL/);
  assert.doesNotMatch(sql.text, /SET.*"processingAttempts" = /);
  return count;
}];

function statusFixture(steps, accountStatus = "ACTIVE", { authFailure, sessionFailure, env = {} } = {}) {
  const s = scriptDb(steps);
  const ticks = [];
  s.db.photographer = { findUnique: async ({ where }) => {
    assert.equal(where.id, OWNER);
    s.calls.push({ accountLookup: true });
    if (authFailure) throw authFailure;
    return { id: OWNER, role: "PHOTOGRAPHER", status: accountStatus, sessionRevision: 0 };
  } };
  s.db.photo.findMany = forbidden;
  class StatusClock extends Date { static now() { return STATUS_NOW; } }
  const h = harness({
    "src/lib/db.ts": { prisma: s.db },
    "src/lib/auth.ts": { authOptions: {} },
    "next-auth": { getServerSession: async () => {
      if (sessionFailure) throw sessionFailure;
      return accountStatus === null ? null : { user: { id: OWNER, sessionRevision: 0 } };
    } },
    "src/lib/processing-dispatch.ts": { dispatchProcessingTick: async (id) => { ticks.push(id); }, processingLog() {} },
  }, env, { Date: StatusClock });
  const { GET } = h.load("src/app/api/events/[id]/processing-status/route.ts");
  return { ...s, ticks, h, run: (id = EVENT) => GET({}, { params: Promise.resolve({ id }) }) };
}

function assertStatusWork(s, statements, transactions = 0, lockCount = 0, updates = 0) {
  s.done();
  assert.equal(s.calls.filter((q) => !q.transaction).length, statements);
  assert.equal(s.calls.filter((q) => q.transaction).length, transactions);
  assert.equal(s.calls.filter((q) => q.text?.includes("FOR UPDATE")).length, lockCount);
  assert.equal(s.calls.filter((q) => q.text?.startsWith('UPDATE "Photo"')).length, updates);
}

test("status uses shared SQL eligibility and preserves legacy contract plus cycle/error metadata", async () => {
  const rows = [statusPhoto("FAILED", { processingAttempts: 4, eligible: true,
    processingError: "Failed https://secret@example.invalid/?token=secret" }),
  statusPhoto("FAILED", { id: "other", processingAttempts: 6 })];
  const s = statusFixture([gate(), photoSnapshot(rows)]);
  const result = await s.run();
  assert.equal(result.status, 200); const body = await result.json();
  assert.equal(body.photosToProcess.length, 1); assert.equal(body.photosToProcess[0].retry.cycle, 2);
  assert.equal(body.stats.failedCount, 2); assert.equal(body.stats.exhaustedCount, 1); assert.equal(body.stats.queuedCount, 1);
  assert.equal(body.photos[1].retry.canManualRetry, true); assert.doesNotMatch(body.photos[0].processingError, /secret/);
  assert.equal(Object.hasOwn(body.photos[0], "eligible"), false);
  assert.equal(Object.hasOwn(body.photos[0], "terminalLeaseExpired"), false);
  const shared = s.h.load("src/lib/processing-policy.ts").processingEligibility().sql.replace(/\s+/g, " ").trim();
  assert.ok(s.calls[2].text.includes(shared));
  assertStatusWork(s, 3);
});
test("status rejects unauthenticated, suspended, other-owner and blocked access before work enumeration", async () => {
  for (const [account, eventSteps, eventId, expected, statements, restriction] of [
    [null, [], EVENT, 401, 0],
    ["SUSPENDED", [], EVENT, 403, 1, { suspended: true }],
    ["ACTIVE", [], "invalid", 400, 1],
    ["ACTIVE", [gate([])], EVENT, 401, 2],
    ["ACTIVE", [gate([{ isBlocked: true, needsTerminalSweep: false }])], EVENT, 403, 2, { blocked: true }],
  ]) {
    const s = statusFixture(eventSteps, account);
    const result = await s.run(eventId);
    assert.equal(result.status, expected);
    assert.deepEqual((await result.json()).restrictions, restriction);
    assertStatusWork(s, statements);
    assert.deepEqual(s.ticks, []);
  }
});

const sensitiveFailure = "postgresql://private.invalid/secret signed.example.invalid private.jpg";
const prismaFailure = (code) => new Prisma.PrismaClientKnownRequestError(sensitiveFailure, {
  code, clientVersion: "5.22.0",
});

test("status reports auth infrastructure failures as retryable HTTP 500 with sanitized stage diagnostics", async () => {
  for (const [opts, statements, stage, category, code] of [
    [{ authFailure: prismaFailure("P2024") }, 1, "lookup_photographer", "pool_timeout", "P2024"],
    [{ authFailure: prismaFailure("P2028") }, 1, "lookup_photographer", "transaction_error", "P2028"],
    [{ authFailure: prismaFailure("P9999") }, 1, "lookup_photographer", "database_error", undefined],
    [{ sessionFailure: new Error(sensitiveFailure) }, 0, "authenticate", "unexpected_error", undefined],
  ]) {
    const s = statusFixture([], "ACTIVE", opts);
    const response = await s.run();
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "Internal Server Error" });
    assertStatusWork(s, statements);
    const line = s.h.logs[0][0], log = JSON.parse(line);
    assert.equal(log.source, "processing-status");
    assert.equal(log.stage, stage);
    assert.equal(log.category, category);
    assert.equal(log.prismaCode, code);
    assert.equal(typeof log.stageWallMs, "number");
    assert.doesNotMatch(line, /private|signed\.example|P9999/);
  }
});

test("a failed status snapshot reports a generic retryable server error without a sweep or handoff", async () => {
  const s = statusFixture([gate(), [/AS "eligible"/, () => { throw prismaFailure("P2024"); }]]);
  const response = await s.run();
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Internal Server Error" });
  assert.deepEqual(s.ticks, []);
  assertStatusWork(s, 3);
  const [line] = s.h.logs[0];
  assert.equal(JSON.parse(line).stage, "photo_snapshot");
  assert.equal(JSON.parse(line).prismaCode, "P2024");
  assert.doesNotMatch(line, /private|signed\.example/);
});

test("successful status stage timings require explicit development opt-in", async () => {
  for (const [env, logged] of [
    [{ NODE_ENV: "development", GALLERY_PERFORMANCE_TIMINGS: "1" }, true],
    [{ NODE_ENV: "development" }, false],
    [{ NODE_ENV: "production", GALLERY_PERFORMANCE_TIMINGS: "1" }, false],
  ]) {
    const s = statusFixture([gate(), photoSnapshot()], "ACTIVE", { env });
    assert.equal((await s.run()).status, 200);
    assertStatusWork(s, 3);
    assert.equal(s.h.logs.length, Number(logged));
    if (logged) assert.deepEqual(Object.keys(JSON.parse(s.h.logs[0][0]).stagesWallMs),
      ["authenticate", "lookup_photographer", "event_lookup", "photo_snapshot"]);
  }
});

test("worker lock and fenced failure update errors keep photo and attempt context and rethrow safely", async () => {
  const p2028 = prismaFailure("P2028"), p2024 = prismaFailure("P2024");
  const s = scriptDb([[/FROM "Photographer" .*FOR UPDATE/, () => { throw p2028; }],
    [/UPDATE "Photo"/, () => { throw p2024; }]]);
  const h = harness({ "src/lib/db.ts": { prisma: s.db } });
  const worker = h.load("src/lib/processing.ts");
  await assert.rejects(worker.finalizePhotoProcessing(CONTEXT, FINAL, s.db), (error) => error === p2028);
  await assert.rejects(worker.markProcessingFailed(CONTEXT, sensitiveFailure, s.db), (error) => error === p2024);
  s.done();
  assert.equal(s.calls.filter((call) => call.transaction).length, 1);
  assert.doesNotMatch(JSON.stringify(h.logs), /private|signed\.example/);
  const entries = h.logs.map(([line]) => JSON.parse(line));
  assert.deepEqual(entries.map(({ source, stage, prismaCode, eventId, photoId, attempt }) =>
    [source, stage, prismaCode, eventId, photoId, attempt]), [
    ["processing-finalization", "lock_photographer", "P2028", EVENT, PHOTO, 4],
    ["processing-failure-update", "mark_failed", "P2024", EVENT, PHOTO, 4],
  ]);
});
test("status cap counts live leases only; legacy null leases stay visible but are never offered for reclaim", async () => {
  for (const live of [false, true]) {
    const leases = ["legacy-one", "legacy-two"].map((id) => statusPhoto("PROCESSING", { id, processingAttempts: 1,
      processingLeaseExpiresAt: live ? new Date(STATUS_NOW + 300000) : null }));
    const s = statusFixture([gate(), photoSnapshot([...leases, statusPhoto("UPLOADED")])]);
    const response = await s.run();
    const body = await response.json();
    assert.equal(body.stats.processingCount, 2); assert.equal(body.stats.liveProcessingCount, live ? 2 : 0);
    assert.equal(body.photosToProcess.length, live ? 0 : 1);
    assert.equal(body.photos.slice(0, 2).every((photo) => photo.retry.eligible === false), true);
    assertStatusWork(s, 3);
  }
});

test("empty, READY, PENDING, and valid live terminal-attempt leases use the three-read status path", async () => {
  for (const [photos, ready, pending, live] of [
    [[], 0, 0, 0],
    [[statusPhoto("READY")], 1, 0, 0],
    [[statusPhoto("PENDING", { canCheckUpload: true }), statusPhoto("PENDING", { id: "legacy" })], 0, 2, 0],
    [[statusPhoto("PROCESSING", { processingAttempts: 3, processingLeaseExpiresAt: new Date(STATUS_NOW + 1) })], 0, 0, 1],
  ]) {
    const s = statusFixture([gate(), photoSnapshot(photos)]);
    const response = await s.run();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ["photosToProcess", "photos", "restrictions", "stats"]);
    assert.deepEqual(body.stats, { pendingCount: pending, processingCount: live, liveProcessingCount: live,
      readyCount: ready, failedCount: 0, queuedCount: 0, exhaustedCount: 0 });
    assert.deepEqual(body.restrictions, { blocked: false, suspended: false });
    if (pending) assert.deepEqual(body.photos.map((photo) => photo.canCheckUpload), [true, false]);
    assert.doesNotMatch(JSON.stringify(body), /private-key|terminalLeaseExpired|needsTerminalSweep/);
    assert.deepEqual(s.ticks, []);
    assertStatusWork(s, 3);
  }
});

test("expired nonterminal lease stays eligible for owner recovery with three reads", async () => {
  const s = statusFixture([gate(), photoSnapshot([
    statusPhoto("PROCESSING", { processingAttempts: 4, processingLeaseExpiresAt: new Date(STATUS_NOW), eligible: true }),
  ])]);
  const body = await (await s.run()).json();
  assert.equal(body.photosToProcess[0].id, PHOTO);
  assert.equal(body.photos[0].retry.terminalRecoveryPending, false);
  assert.equal(body.stats.queuedCount, 1);
  assert.deepEqual(s.ticks, []);
  assertStatusWork(s, 3);
});

test("terminal expiry uses the same database-clock predicate for the gate, eligibility and locked sweep", async () => {
  const s = statusFixture([gate([{ isBlocked: false, needsTerminalSweep: true }]), ...locks(),
    terminalUpdate(1), photoSnapshot([statusPhoto("FAILED", { processingAttempts: 6 }),
      statusPhoto("UPLOADED", { id: "queued" })])]);
  const response = await s.run();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(s.ticks, [EVENT]);
  assert.equal(body.photos[0].retry.canManualRetry, true);
  assert.equal(body.stats.exhaustedCount, 1);
  assert.deepEqual(body.photosToProcess.map(({ id }) => id), ["queued"]);
  const predicate = s.h.load("src/lib/processing-policy.ts").terminalLeaseExpired().sql.replace(/\s+/g, " ").trim();
  assert.match(predicate, /"processingAttempts" >= 3 AND p\."processingAttempts" % 3 = 0/);
  assert.match(predicate, /"processingLeaseExpiresAt" IS NOT NULL/);
  assert.match(predicate, /"processingLeaseExpiresAt" <= CURRENT_TIMESTAMP/);
  assert.ok([s.calls[1], s.calls[5], s.calls[6]].every(({ text }) => text.includes(predicate)));
  assert.deepEqual({ ...s.calls[2].transaction }, { maxWait: 15000, timeout: 30000 });
  assertStatusWork(s, 6, 1, 2, 1);
});

test("terminal candidate can disappear before the locked update without dispatching a tick", async () => {
  const s = statusFixture([gate([{ isBlocked: false, needsTerminalSweep: true }]), ...locks(), terminalUpdate(0),
    photoSnapshot([statusPhoto("READY"), statusPhoto("UPLOADED", { id: "queued" })])]);
  assert.equal((await s.run()).status, 200);
  assert.deepEqual(s.ticks, []);
  assertStatusWork(s, 6, 1, 2, 1);
});

test("expiry after a negative gate is swept during the same request and the candidate list is refreshed", async () => {
  const s = statusFixture([gate(), photoSnapshot([statusPhoto("PROCESSING", {
    processingAttempts: 3, processingLeaseExpiresAt: new Date(STATUS_NOW), terminalLeaseExpired: true, eligible: true,
  })]), ...locks(), terminalUpdate(1), photoSnapshot([statusPhoto("FAILED", { processingAttempts: 3 })])]);
  const body = await (await s.run()).json();
  assert.equal(body.stats.queuedCount, 0);
  assert.equal(body.stats.exhaustedCount, 1);
  assert.deepEqual(body.photosToProcess, []);
  assert.deepEqual(s.ticks, []);
  assertStatusWork(s, 7, 1, 2, 1);
});

test("expiry after the snapshot keeps the browser polling on its existing schedule", async () => {
  for (const offset of [-1, 1]) {
    const s = statusFixture([gate(), photoSnapshot([statusPhoto("PROCESSING",
      { processingAttempts: 3, processingLeaseExpiresAt: new Date(STATUS_NOW + offset) })])]);
    const body = await (await s.run()).json();
    assert.deepEqual(body.photosToProcess, []);
    const { processingPollDelay } = s.h.load("src/lib/processing-status.ts");
    assert.equal(processingPollDelay(body), 5000);
    assertStatusWork(s, 3);
  }
});

test("sweep gate does not bypass current event restrictions under lock", async () => {
  const [accountLock, eventLock] = locks();
  const s = statusFixture([gate([{ isBlocked: false, needsTerminalSweep: true }]), accountLock,
    [eventLock[0], [{ photographerId: OWNER, isBlocked: true }]]]);
  assert.equal((await s.run()).status, 500);
  assert.deepEqual(s.ticks, []);
  assertStatusWork(s, 4, 1, 2, 0);
});
for (const result of [{ success: true }, { success: false, error: "safe failure" },
  { skipped: true, reason: "race", outcome: "lost-race" }, { skipped: true, reason: "full", outcome: "concurrency-limit" },
  { skipped: true, reason: "sweep", outcome: "terminal-sweep" }, { skipped: true, reason: "lease lost", outcome: "interrupted" }]) {
  test(`owner POST compatibility: ${result.outcome || (result.success ? "success" : "failure")}`, async () => {
    let calls = 0, ticks = 0;
    const h = harness({ "src/lib/auth-guards.ts": { requireActivePhotographer: async () => ({ id: OWNER }) },
      "src/lib/processing.ts": { processPhotoCore: async (id, owner) => { calls++; assert.equal(id, PHOTO); assert.equal(owner, OWNER); return result; } },
      "src/lib/db.ts": { prisma: { photo: { findFirst: async () => ({ eventId: EVENT }) } } },
      "src/lib/processing-worker.ts": { findProcessingCandidate: async () => candidate },
      "src/lib/processing-dispatch.ts": { dispatchProcessingTick: async () => { ticks++; }, processingLog() {} } });
    const route = h.load("src/app/api/photos/[id]/process/route.ts");
    const response = await route.POST({}, { params: Promise.resolve({ id: PHOTO }) });
    assert.equal(route.maxDuration, 60); assert.equal(calls, 1);
    assert.equal(response.status, !result.skipped && !result.success ? 500 : 200);
    assert.equal(ticks, ["lost-race", "concurrency-limit"].includes(result.outcome) ? 0 : 1);
  });
}
test("existing Sharp/R2 pipeline: one claim, exact transforms, attempt keys and 45s I/O deadlines", async () => {
  const s = claimDb([...locks(), [/UPDATE "Photo"/, 0], [/COUNT\(\*\)/, [{ count: 0 }]],
    [/UPDATE "Photo" p/, [{ id: PHOTO, eventId: EVENT, originalKey: "original", processingAttempts: 4, processingLeaseExpiresAt: new Date(Date.now() + 300000) }]],
    ...locks(), [/UPDATE "Photo"/, 1], ...locks(), [/UPDATE "Photo"/, 1], [/UPDATE "Event"/, [{ photoCount: 1, storageBytes: 125n }]]]);
  const transforms = [], objects = [];
  const instance = { rotate() { transforms.push("rotate"); return this; }, metadata: async () => ({ width: 6000, height: 4000 }),
    clone() { return this; }, resize(options) { transforms.push(options); return this; }, webp(options) { transforms.push(options); return this; }, toBuffer: async () => Buffer.from("webp") };
  const h = harness({ "src/lib/db.ts": { prisma: s.db }, sharp: (buffer, options) => {
    assert.equal(buffer.toString(), "original"); assert.equal(options.limitInputPixels, 100000000); return instance;
  }, "src/lib/r2.ts": { R2_BUCKET_NAME: "offline-private", R2_PUBLIC_BUCKET_NAME: "offline-public", r2Client: {
    send: async (command, options) => { objects.push(command); assert.ok(options.abortSignal);
      return command.kind === "GetObjectCommand" ? { Body: { transformToByteArray: async () => Buffer.from("original") } } : {}; } } } });
  assert.equal((await h.load("src/lib/processing.ts").processPhotoCore(PHOTO, OWNER)).success, true); s.done();
  assert.equal(objects.length, 3); assert.equal(objects[0].input.Bucket, "offline-private");
  assert.equal(objects[1].input.Key, `events/${EVENT}/web/${PHOTO}_a4.webp`);
  assert.equal(objects[2].input.Key, `events/${EVENT}/thumbs/${PHOTO}_a4.webp`);
  assert.equal(transforms[1].width, 2048); assert.equal(transforms[2].quality, 82);
  assert.equal(transforms[3].width, 480); assert.equal(transforms[4].quality, 75);
  const source = fs.readFileSync(path.join(ROOT, "src/lib/processing.ts"), "utf8");
  assert.equal((source.match(/AbortSignal\.timeout\(45_000\)/g) || []).length, 3);
});
test("pipeline failure records a sanitized error with the exact token, leaving retry scheduling to eligibility", async () => {
  const s = scriptDb([[/UPDATE "Photo"/, 1]]);
  const h = harness({ "src/lib/db.ts": { prisma: s.db }, "src/lib/r2.ts": { r2Client: { send: async () => { throw new Error("https://credential:secret@example.invalid"); } } } });
  const result = await h.load("src/lib/processing.ts").processClaimedPhoto(CONTEXT); s.done();
  assert.equal(result.success, false); assert.doesNotMatch(result.error, /secret|credential/);
  assert.ok(s.calls[0].values.includes(4)); assert.doesNotMatch(JSON.stringify(h.logs), /secret|credential/);
});
test("daily cron is exactly one recovery GET at a Hobby-compatible daily schedule", () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
  assert.deepEqual(config.crons, [{ path: "/api/internal/processing/tick", schedule: "0 3 * * *" }]);
});

test("integration runner fails closed before clients load, without opt-in or with an unapproved target", () => {
  for (const [optIn, database, expected] of [
    [undefined, undefined, 0], ["1", undefined, 1],
    ["1", "postgresql://postgres.ctakeggqzevyvnijwayy:dummy@aws-0-ap-northeast-2.pooler.supabase.com:5433/postgres", 1],
    ["1", "postgresql://postgres.hzwyxlkkjnchptsmuzmw:dummy@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres", 1],
    ["1", "postgresql://postgres.other:dummy@aws-0-ap-northeast-2.pooler.supabase.com:5432/postgres", 1],
  ]) {
    const env = { SystemRoot: process.env.SystemRoot };
    if (optIn) env.GALLERY_RUN_DEV_DB_TESTS = optIn;
    if (database) env.DATABASE_URL = database;
    const result = spawnSync(process.execPath, [path.join(ROOT, "tests/phase2a-worker-concurrency.test.js")], { env, encoding: "utf8" });
    assert.equal(result.status, expected);
    if (expected) assert.match(result.stderr, /isolated development database target not verified/);
    else assert.match(result.stdout, /SKIPPED/);
    assert.doesNotMatch(result.stdout + result.stderr, /dummy|postgresql:\/\//);
  }
});
test("owner detail reads matching stored counters and still triggers recovery; repair remains available to owner and admin", async () => {
  for (const [admin, mismatch, blocked] of [[false, false, false], [false, false, true], [false, true, false], [true, true, false]]) {
    const event = { id: EVENT, photographerId: OWNER, isBlocked: false, name: "Offline", photos: [],
      photographer: { id: OWNER, status: "ACTIVE", name: "Owner", email: "offline@example.invalid" },
      photoCount: mismatch ? 999 : 0, storageBytes: mismatch ? 999n : 0n,
      date: new Date(0), createdAt: new Date(0), status: "DRAFT", publicId: "offline" };
    event.isBlocked = blocked;
    const order = [];
    const { matchesReadyPhotoCounters } = harness().load("src/lib/event-counters.ts");
    const jsx = (type, props) => ({ type: typeof type === "function" ? "component" : type, props });
    const h = harness({ "src/lib/auth-guards.ts": { requireActivePhotographer: async () => { order.push("auth"); return { id: OWNER }; }, requireAdmin: async () => { order.push("auth"); } },
      "src/lib/db.ts": { prisma: { event: { findUnique: async () => { order.push("read"); return event; } },
        $transaction: forbidden, $queryRaw: forbidden, photo: { count: async () => 0 }, auditLog: { findMany: async () => [] } } },
      "src/lib/event-counters.ts": { matchesReadyPhotoCounters,
        repairOwnerEventCounters: async (id, owner) => {
          assert.equal(id, EVENT); assert.equal(owner, OWNER); order.push("repair"); return { photoCount: 0, storageBytes: 0n };
        },
        reconcileEventCountersForRead: async (id, owner) => {
          assert.equal(id, EVENT); assert.equal(owner, undefined); order.push("reconcile"); return { photoCount: 7, storageBytes: 2097152n };
        } },
      "src/lib/processing-dispatch.ts": { dispatchProcessingTick: async () => { order.push("tick"); return { accepted: true }; } },
      "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" }, "next/navigation": { notFound: forbidden },
      "next/link": "link", "lucide-react": new Proxy({}, { get: () => "icon" }),
      "./BulkUploader": "uploader", "./ProcessingDriver": "driver", "./GalleryGrid": "grid", "./PublishToggle": "toggle", "./EventBlockControl": "block", "./EventDeletion": "deletion",
    });
    const page = h.load(admin ? "src/app/admin/events/[id]/page.tsx" : "src/app/dashboard/events/[id]/page.tsx").default;
    const tree = await page({ params: Promise.resolve({ id: EVENT }), searchParams: Promise.resolve({}) });
    if (admin) {
      assert.deepEqual(order, ["auth", "read", "reconcile"]);
      assert.equal(event.photoCount, 7); assert.equal(event.storageBytes, 2097152n);
      const serialized = JSON.stringify(tree, (_, value) => typeof value === "bigint" ? value.toString() : value);
      assert.match(serialized, /"children":7/); assert.match(serialized, /2\.00 MB/);
      assert.equal(order.includes("tick"), false);
    } else {
      assert.deepEqual(order, ["auth", "read", ...(mismatch ? ["repair"] : []), ...(blocked ? [] : ["tick"])]);
      assert.equal(event.photoCount, 0);
      assert.equal(event.storageBytes, 0n);
    }
  }
});
