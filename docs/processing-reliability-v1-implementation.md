# Processing Reliability V1 — implementation and operator handoff

Date: 25 November 2026. Branch: `main`. Starting commit: `389e11aca60d09f708968f8f4db3943268a9ffc8`.

Backend and frontend code are ready for source review. Nothing was committed, pushed or deployed. Verified development-database integration suites were executed with disposable records and scoped cleanup. No real R2 objects were created or deleted. This is implementation evidence, not a claim of measured Vercel reliability. See [the frontend verification and deployment checklist](processing-reliability-v1-frontend-verification.md) for current results and manual smoke tests.

## Architecture baseline

The repository contains `docs/gallery_processing_reliability_v1_plan.md`, including its concluding **Final execution design**. There is no `gallery_processing_reliability_v1_plan(7).md`. The final design and the operator's complete backend implementation request are the implementation baseline. The earlier exploratory scheduler text is superseded. The shelved Preview benchmark branch was not imported.

PostgreSQL remains the queue. Each internal tick selects once, claims at most once, and processes at most one photo. There is no new schema, migration, dependency, external queue, global concurrency limit, retry timer, or batch-processing loop.

## Files

New runtime files:

- `src/lib/processing-policy.ts`: the SQL eligibility fragment shared by discovery, claim, and status; retry metadata and UUID validation.
- `src/lib/processing-dispatch.ts`: constant-time bearer authentication, trusted origin validation, sanitized logs, and awaited three-second HTTP acceptance handoff.
- `src/lib/processing-worker.ts`: oldest-first candidate discovery, one-photo processing pass, and exactly one eligible same-event continuation.
- `src/lib/event-counters.ts`: READY-only aggregate reconciliation and authorized page-read reconciliation.
- `src/app/api/internal/processing/tick/route.ts`: authenticated GET, `after()` registration, 202 acceptance, no-store, `maxDuration = 60`.
- `vercel.json`: one daily recovery cron, `0 3 * * *`.
- `src/lib/processing-status.ts`: browser-safe status presentation, accurate READY progress, retry eligibility and allowlisted error messages.
- `src/lib/processing-poller.ts`: non-overlapping observation and rate-limited supplementary owner-route recovery.

Modified runtime files:

- `src/lib/processing.ts`: authoritative event cap, retry cycles, terminal sweep outcomes, shared claimed-photo pipeline, aggregate finalization, manual retry, and locked status recovery. Existing image transforms, attempt-specific keys, five-minute leases, transaction limits, and 45-second R2 deadlines remain.
- `src/app/dashboard/events/[id]/actions.ts`: dispatch only after the upload transition commits; authenticated manual retry action.
- `src/app/api/photos/[id]/process/route.ts`: preserve owner processing and the 60-second duration; use the same policy and continuation rule, including interrupted claimed work.
- `src/app/api/events/[id]/processing-status/route.ts`: retain legacy `photosToProcess`/`stats`, add per-photo retry/error metadata, return explicit blocked/suspended conditions, and recover expired cycle boundaries under locks.
- `src/app/dashboard/events/[id]/ProcessingDriver.tsx`: event-level READY progress and state counts, paged photo details, individual exhausted-cycle retry, safe errors, observation lifecycle and supplementary recovery. Server triggers remain primary.
- `src/app/dashboard/events/[id]/page.tsx`: ownership check, locked reconciliation, refreshed counters, awaited recovery tick, and explicitly sanitized processing props. A server observation timestamp seeds client rendering consistently.
- `src/app/dashboard/events/[id]/BulkUploader.tsx`: explicitly separates original transfer/verification from processing completion, protects queued uploads from accidental navigation, and sanitizes displayed errors.
- `src/app/dashboard/events/[id]/GalleryGrid.tsx`: removes the stale duplicated queue summary; displays READY tiles in batches of 120 without changing protected image delivery.
- `src/app/admin/events/[id]/page.tsx`: admin authorization, locked reconciliation, then render fresh aggregate values.

Validation files:

- New `tests/processing-reliability.test.js`: 50 offline tests evaluating actual TypeScript modules with explicitly injected DB, storage, HTTP, Sharp, authentication and Next request-context doubles. Unknown imports and external calls fail. These tests check orchestration, bound SQL construction, policy, authorization, fencing predicates, reconciliation invocation, and page rendering; they do not execute PostgreSQL SQL or Sharp itself.
- Modified `tests/phase2a-worker-concurrency.test.js`: original scenarios 1–14 retain behavioral coverage. Scenario 10 now asserts the distinct terminal-sweep outcome and cycle-specific error text. Scenarios 15–22 add real PostgreSQL checks for the cap, cycles, retry rejection, backoff, stale tokens and counters. Pre-generated owner IDs make cleanup safe even after partial fixture setup. A development-target opt-in guard runs before any client or production module initialization.
- New `tests/processing-build-offline.cjs`: repeatable isolated webpack build check; copies source/config/public assets only, uses a node_modules junction, synthetic child-process configuration, Next's font test hook, and a JS network blocker. It never copies `.env` files. It removes the junction before deleting its own uniquely named temporary directory under `.next`. It does not start the app or invoke processing. A successful check is compilation/prerender evidence with stubs, not validation of real fonts, deployment configuration, Turbopack, or live services.
- `tests/processing-frontend.test.js` adds 24 offline component, polling, security and progress tests. Existing module loading was extracted to `tests/helpers/processing-loader.cjs`; the original 50 assertions/scenarios remain. `tests/helpers/processing-ui-fixtures.cjs` supplies service-free actual-component renders.
- `tests/run-dev-integration.cjs` verifies the Seoul target before launching an allowlisted suite, supplies synthetic storage configuration, streams redacted output, and supports narrowly scoped recovery of explicitly supplied worker-test IDs. Its test-child preload (`tests/helpers/no-storage-requests.cjs`) rejects unmocked S3 sends.
- Admin test cleanup now uses pre-generated test-owner IDs, never a global bootstrap-actor selector; storage cleanup cases record exact deletion commands through mocks.

## Execution flow

1. `verifyUpload()` retains active-account, ownership, event restriction and original-object HEAD checks. HEAD establishes existence under the existing implementation; it does not establish content integrity. The locked conditional `PENDING → UPLOADED` transition commits first.
2. Only a changed row triggers `dispatchProcessingTick(eventId)`. The destination comes from server configuration. The action awaits HTTP acceptance for at most three seconds. A rejected/failed dispatch returns `{ accepted: false }`; the upload remains successful and durable.
3. GET `/api/internal/processing/tick` checks the server-only bearer secret, validates an optional event UUID, registers `after()` on this tick request, and returns 202 with no-store headers. A 202 means accepted, not processed or guaranteed to finish.
4. `runProcessingPass()` selects one eligible photo ordered by `createdAt, id`. Owner identity comes from joined Photo/Event/Photographer rows. A five-second soft selection-budget check can stop before claiming; it cannot bound database waits or guarantee completion of later stages.
5. `claimPhotoProcessing()` rechecks restrictions and eligibility under photographer → event → photo serialization. It sweeps an expired cycle boundary first. Otherwise it counts live event leases and refuses at two, before incrementing the token. The conditional claim increments exactly once and grants the existing five-minute lease.
6. `processClaimedPhoto()` runs the existing pipeline without re-claiming: original GET, full buffer, Sharp rotate/metadata, 2048px quality-82 WebP, 480px quality-75 WebP, exact-token lease renewal, sequential derivative PUTs, fenced finalization.
7. Successful finalization writes READY plus derivative keys/sizes, clears error/lease, and aggregates counters inside the same locked transaction. A rejected finalization changes no counters and retains the existing best-effort deletion of that attempt's derivatives.
8. A caught processing failure is recorded only for the exact token and an unexpired lease. Stored/client error text is generic; server logs identify the fixed pipeline stage without raw SDK errors or URLs. A hard platform kill cannot run this catch or cleanup.
9. After a claimed photo finishes or a terminal sweep succeeds, the pass checks for another eligible row on the same event. If one exists it awaits exactly one new authenticated GET acceptance. There is no recursive pipeline call or nested `after()`. Empty, lost-race and full-event outcomes stop without continuation. The owner-authenticated POST uses the same rule.

## Database and retry invariants

Discovery is advisory. Claim holds the existing photographer and event row locks and is authoritative. Every worker entry point shares that claim. Renewal/finalization preserve those locks; failure marking intentionally remains a photo-only fenced update, as covered by existing scenario 14.

The shared eligibility predicate is:

```sql
p."status" = 'UPLOADED'
OR (p."status" = 'FAILED'
    AND NOT (p."processingAttempts" >= 3 AND p."processingAttempts" % 3 = 0)
    AND (p."processingAttempts" = 0
         OR (p."processingAttempts" % 3 = 1 AND p."updatedAt" <= CURRENT_TIMESTAMP - INTERVAL '15 seconds')
         OR (p."processingAttempts" % 3 = 2 AND p."updatedAt" <= CURRENT_TIMESTAMP - INTERVAL '60 seconds')))
OR (p."status" = 'PROCESSING'
    AND p."processingLeaseExpiresAt" IS NOT NULL
    AND p."processingLeaseExpiresAt" <= CURRENT_TIMESTAMP)
```

The code quotes identifiers and binds parameters through Prisma SQL. Legacy FAILED rows with zero attempts are immediately eligible, maintaining compatibility for rows that have never claimed a processing attempt. FAILED cycle boundaries 3, 6, 9… remain exhausted regardless of age. Expired PROCESSING boundaries are included for recovery, then swept without incrementing. Expired attempt 4 can become 5; expired attempt 6 becomes FAILED at 6. PROCESSING eligibility uses only lease expiry, never `updatedAt`.

Manual retry requires an active authenticated owner and an unblocked event; the locked conditional update accepts only exhausted FAILED rows. It clears error/lease and sets UPLOADED, preserving attempt tokens and object keys. The next claim after manual retry of attempt 3 becomes attempt 4. Simultaneous retries can change the row only once. No storage deletion is performed.

Finalization, renewal and failure updates retain exact token, PROCESSING status, matching event and `processingLeaseExpiresAt > CURRENT_TIMESTAMP` predicates. Lost races, cap refusal and terminal sweeps do not increment attempts.

Aggregate reconciliation sets (rather than increments):

```sql
photoCount = COUNT(READY photos)
storageBytes = COALESCE(SUM(COALESCE(originalSizeBytes, 0)
                          + COALESCE(webSizeBytes, 0)
                          + COALESCE(thumbSizeBytes, 0)), 0)
```

Only READY rows contribute. Empty events produce zero. Page reconciliation holds the Event lock only and acquires no later Photographer lock, so it does not reverse worker lock order. The owner is rechecked under that Event lock. Public gallery reads have no reconciliation writes. No global scan was added. No Prisma schema or migration file was modified.

## Backend/frontend contract

Status preserves `photosToProcess`, `stats.pendingCount`, `processingCount`, `readyCount`, and `failedCount`. It adds `photos`, `queuedCount`, `exhaustedCount`, `liveProcessingCount`, and `restrictions`. Existing Photo enum values remain unchanged: UPLOADED represents queued work; FAILED can be waiting for backoff or exhausted. Each photo's `retry` describes cycle, cyclePosition, exhausted, canManualRetry, retryAt, backoffEligible, leaseExpired, terminalRecoveryPending, and eligible. `retry.eligible` is taken from the shared SQL work list rather than relying on application-clock estimates.

Suspended accounts and blocked events receive 403 with a restriction flag, no photo work list. Another owner's event remains unauthorized. Arbitrary legacy error strings are replaced with fixed safe messages in status responses, initial processing props and the admin display; URLs, tokens and stack traces are not echoed. Two live leases return no `photosToProcess`; null-lease legacy rows stay visible in the legacy processingCount but do not consume a live-lease slot. The new UI classifies them as needing inspection, not live work. Authoritative enforcement remains in claim.

The browser observes every five seconds while work is queued/live/eligible, every fifteen seconds during FAILED backoff, and stops for idle/READY/exhausted/pending-only/invalid-lease snapshots. Upload completion, retry acceptance, explicit refresh and foregrounding resume checks. Hidden/unmounted pages cancel timers and requests; reads do not overlap. Errors use bounded exponential polling delays up to thirty seconds. A display-only clock marks lease expiry even if a read stalls; it never initiates work.

Server upload/page triggers and independent tick continuation are primary. An open page can send one supplementary authenticated owner POST after a thirty-second grace, at most one in flight and at most once per thirty seconds. It never calls the internal tick or receives CRON_SECRET. Exhausted, invalid and backoff rows are excluded. Manual retry is per-photo, prevents duplicate submission, separates acceptance from READY, and refreshes status. Accepted controls remain suppressed through a stale pre-transition snapshot. There is no bulk processing retry.

## Authentication and configuration

- `CRON_SECRET` is required server-side. Missing, empty, malformed or wrong authentication is rejected. SHA-256 digests give fixed-length inputs for `timingSafeEqual`; no token appears in a URL, response, client module or log.
- `PROCESSING_INTERNAL_ORIGIN` is the preferred private server setting. An existing `NEXTAUTH_URL` origin is the fallback. Both must be a root HTTPS origin without userinfo, path, query or fragment. Plain HTTP is permitted only for localhost/loopback with NODE_ENV=development. No incoming Host/X-Forwarded-Host header or user URL is consulted.
- Dispatch uses GET, `cache: no-store`, `redirect: manual` and a three-second abort. Redirects are refused so the bearer cannot be forwarded to another origin. Configure the final canonical origin without redirects. Deployment protection/firewall settings must allow the authenticated server handoff and Vercel Cron; a photographer cookie is not tick authorization.
- The internal route ignores photographer identity supplied by a caller; owner identity is derived from DB relationships and rechecked in claim.
- Existing owner actions/routes continue to authenticate against the current database account, not stale JWT status alone. Event blocking and photographer suspension are rechecked under worker locks. The proxy matches dashboard/admin navigation only and does not intercept the internal tick.
- Logs use fixed outcome/stage labels and validated event IDs. No raw exception, connection URL, authorization header, presigned URL or secret is logged by the added paths. No external monitoring system is added.

No environment file, live variable, R2 client configuration or production setting was changed. Development test records were created and cleaned up only within verified test ownership.

## Cron, failures and operational limitations

The daily recovery schedule is `0 3 * * *`: the 03:00–03:59 UTC hour, or 08:30–09:29 IST. Hobby permits daily cron with hour-level precision; this was verified against [Vercel's official cron usage documentation](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) on 25 November 2026. No guarantee of delivery, retries or same-day completion follows from the cron configuration.

The internal tick and existing owner POST both retain `maxDuration = 60`. [Next's after documentation](https://nextjs.org/docs/app/api-reference/functions/after) and the installed package's guide state that after work shares that route's configured duration. It is not another 60 seconds after response. The original GET and two derivative PUT deadlines remain 45 seconds each; those nominal deadlines already total 135 seconds before CPU/database work. No Vercel throughput or completion timing has been measured here.

- A killed invocation leaves its last committed state. An active lease can occupy a slot for up to the existing five minutes after claim/renewal. Later ticks reclaim an expired mid-cycle lease or terminally sweep an expired boundary. Hard kills cannot emit a final outcome log or guarantee deletion of uploaded objects.
- Failed acceptance or a kill before continuation can stop a chain. Durable rows wait for another upload, event-page trigger, status-driven owner request, or a delivered daily recovery cron.
- FAILED backoff does not schedule a future tick. The last failed row can wait indefinitely without another trigger. There are no sleeps or retry timers.
- A failure after uploading only one derivative can leave an orphan. Existing attempt-specific keys prevent later attempts from overwriting it; existing rejected-finalization cleanup is preserved. There is no new orphan scanner or destructive cleanup feature.
- Multiple events can collectively exceed two concurrent photos. There is no global cap. Memory, CPU and Vercel request limits need measurement with real fixtures.
- Detail-page reconciliation adds a locked aggregate write; the status response returns per-photo metadata and adds event locking for terminal recovery. Large events and concurrent page reads need development latency checks. Snapshot work lists can race with new claims; claim remains authoritative.
- Backoff assumes other application code does not update FAILED photo rows during the wait. Clock estimates in retry metadata are advisory; SQL decides eligibility. Legacy PROCESSING rows with null leases need deliberate operator inspection rather than an automatic reset.
- Reverting runtime code to the old lifetime-three-attempt implementation after cycles above three have started will strand those rows under old predicates. Do not reset tokens. Review compatibility before rollback; redeploying code does not undo committed photo states or remove objects.

## Initial backend-only validation evidence

Executed locally:

```powershell
node --test tests/processing-reliability.test.js
node tests/gallery_v1_gate_2_regression_tests.js
node node_modules/typescript/bin/tsc --noEmit --incremental false
node --check tests/processing-reliability.test.js
node --check tests/phase2a-worker-concurrency.test.js
node --check tests/processing-build-offline.cjs
node tests/processing-build-offline.cjs
git diff --check -- src tests/phase2a-worker-concurrency.test.js
```

Results: 50/50 new offline tests passed; Gate 2 exactly 69 passed, zero failed; TypeScript and syntax checks passed; isolated webpack compilation, type generation and all 16 static-page generation steps passed. Git diff checks passed, with Git's existing LF→CRLF notices. Build emits a workspace-root/multiple-lockfile warning from the isolated copy. Real font loading, default Turbopack, service connections and deployment behavior are not covered by this build check.

Scoped ESLint command (passed, zero errors/warnings):

```powershell
node node_modules/eslint/bin/eslint.js src/lib/processing.ts src/lib/processing-worker.ts src/lib/processing-policy.ts src/lib/processing-dispatch.ts src/lib/event-counters.ts 'src/app/api/internal/processing/tick/route.ts' 'src/app/api/photos/[id]/process/route.ts' 'src/app/api/events/[id]/processing-status/route.ts' 'src/app/dashboard/events/[id]/actions.ts' 'src/app/dashboard/events/[id]/page.tsx' 'src/app/admin/events/[id]/page.tsx' 'src/app/dashboard/events/[id]/ProcessingDriver.tsx' tests/processing-reliability.test.js tests/phase2a-worker-concurrency.test.js tests/processing-build-offline.cjs
```

Failures resolved during validation: TypeScript union narrowing for interrupted claimed work; Prisma extended-client transaction typing by narrowing the counter helper to the query interface it needs; the offline VM's missing URLSearchParams global; Next's requirement for an @font-face in the mocked font response; ESLint's reserved `module` variable rule and explicit CommonJS import convention. No assertion was removed or weakened to pass these checks.

At the initial backend-only milestone, database suites were not executed because no target was loaded into the validation process. That limitation is superseded by the verified development runs below; it is retained here as historical context rather than current test evidence.

The migration's pinned SHA-256 remains `cf1d4ccb27393eab253c9d071e09b20c841938a3cdb8621715833ef5b193a56a`. `prisma/`, package manifests/lockfile, db.ts, r2.ts, next.config.ts and all unrelated pending changes remain untouched.

## Operator actions before deployment

1. Review the source diff and this evidence. Commit/push/deployment remain separate operator approvals.
2. When repeating DB validation, use `node tests/run-dev-integration.cjs phase2a-worker-concurrency.test.js`. The runner parses `.env` without displaying values, verifies the exact Seoul project, host, database and ports, and checks DIRECT_URL if present. It sets process-only test opt-in, synthetic storage settings, and the no-storage-request guard. No production URL is permitted. The suite has its own guard before client initialization. Expect 22 passing scenarios and verified scoped cleanup. The current run has passed; only repeat after relevant changes or a new validation requirement.
3. Configure a strong server-only CRON_SECRET and the trusted canonical PROCESSING_INTERNAL_ORIGIN (or verify NEXTAUTH_URL fallback) through the normal approved deployment workflow. Do not use NEXT_PUBLIC variables. Check presence/format/target decisions without printing values, request headers, cookies or presigned URLs. No settings have been changed by this implementation.
4. Retain 60-second limits and the daily cron. Confirm the deployed Vercel plan, cron registration and origin routing/protection. No one-minute Hobby schedule is proposed.
5. On the development stack, verify unauthenticated/wrong-token ticks reject, valid ticks return 202, a browser-closed upload drains via independent ticks, and a failed dispatch leaves UPLOADED recoverable. Verify both owner processing and system workers honor restrictions and the two-lease event cap.
6. Verify READY records, all size columns, aggregate counters (including intentional drift/null/empty cases), exhausted retry cycles, attempt 3→manual retry→4, lease 4→5 recovery, lease 6 terminal sweep, stale fencing, and both backoff windows. Do not reset attempts or bulk-delete storage to simulate recovery.
7. Measure original download, Sharp, each derivative upload, DB/total durations and peak memory for a small photo, a near-limit original, then two concurrent photos. Actual Vercel reliability remains unverified. Stop for an operator decision if work exceeds 60 seconds; do not silently alter limits.
8. If handoffs fail, inspect fixed outcome/stage logs and durable rows safely. Pause further operator testing/deployment as appropriate, retain evidence, allow leases to expire, and review compatible rollback before changing code/settings. This milestone installs no destructive cleanup tooling.

## Current validation evidence — frontend and backend milestone

All 50 existing offline reliability tests plus 24 new tests passed (74 total). Gate 2 remains exactly 69 passed. Verified development suites passed: workers 22/22, authorization 5/5, private derivative authorization 21/21, historical reconciliation 13/13, admin 19/19 (80 database-backed tests). Worker and admin teardown explicitly verified no test owners remain; other suites completed their scoped teardown hooks successfully. The worker suite tests current production helpers; historical reconciliation includes older SQL simulations and is not proof of revision-7 behavior by itself.

The normal `npm run build` (Turbopack, real project path) passed against verified effective development configuration after sandbox access to existing Google Fonts was allowed. This is distinct from the initial synthetic webpack check. TypeScript, scoped ESLint, syntax and diff checks passed. Actual-component desktop/mobile/blocked fixture screenshots were captured with the normal build CSS and every browser network request blocked. These are visual fixture checks, not authenticated browser end-to-end tests.

An initial worker wrapper limit stopped after 17 passing scenarios; its exact recorded fixture IDs were cleaned and independently verified, then the complete suite passed. An admin run initially failed storage cleanup assertions because two old tests expected live R2 deletion; only synthetic account/bucket configuration was present, no object mutation succeeded. Those cases now assert exact mocked deletion commands, the child guard denies unmocked storage access, and all 19 tests passed on rerun. The initial failed assertion also left a READY fixture until suite teardown, causing another case's count mismatch; that interference disappeared when the underlying cleanup cases passed. No assertion was weakened.

## Acceptance status

Backend and frontend requirements are implemented and locally validated, including real development SQL, races, fencing, cycle transitions and counters. Vercel after/202 delivery, canonical-origin/protection settings, daily cron delivery, actual storage processing performance, large-image memory and authenticated browser-closed processing remain operator smoke-test gates. The admin pipeline test exercises real Sharp with mocked R2, not a live storage end-to-end run. No reliability guarantee is asserted.
