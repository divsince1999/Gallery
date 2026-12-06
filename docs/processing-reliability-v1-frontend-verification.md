# Processing Reliability V1 — frontend verification and deployment preparation

25 November 2026. `main`, HEAD `389e11aca60d09f708968f8f4db3943268a9ffc8`. Local changes only; no commit, push, deployment, schema migration, production access or live environment modification.

## Completed implementation

The photographer event page has one authoritative processing panel. It distinguishes pending original uploads, uploaded/queued work, live leases, READY records, FAILED backoff, eligible automatic retry, exhausted cycles, expired leases and legacy invalid/null leases. Only actual READY rows enter the READY numerator. Adding photos changes the denominator; near-complete progress is floored, so unfinished work never rounds up to 100%.

Individual exhausted FAILED rows have a retry button. It shows cycle position separately from total monotonic attempts, prevents duplicate submissions immediately, displays pending/accepted/rejected states, and observes subsequent server state. Acceptance never becomes an optimistic READY result. A stale pre-transition snapshot cannot re-enable the button; a later exhausted cycle can. Old acceptance messages disappear when processing reaches READY or a new exhausted cycle.

The panel renders fifty rows per page with state filters and responsive layout. The READY gallery initially renders 120 lazy-loaded tiles and can show more. It no longer presents a second stale queue summary. Protected image routes and lightbox navigation remain intact.

The uploader explicitly describes original transfer and verification, labels successful originals as uploaded, separates failed file-upload retry from processing retry, and retains navigation protection while files are queued/uploading/verifying. No new bulk processing retry was added.

## Observation and supplementary recovery

- Status GETs do not overlap. Polling is five seconds for queued/live/eligible work, fifteen seconds while only backoff waits remain, and stops for idle, READY-only, exhausted-only, pending-only or invalid-lease-only snapshots.
- New verified uploads, accepted/rejected retry requests, explicit status refresh and foregrounding resume observation. Hidden/unmounted pages cancel timers and abort tracked status/recovery requests. Transient read errors use delays of five, ten, twenty and at most thirty seconds and clearly label last-known results.
- Server upload triggers, route-local `after()` and independently accepted tick continuation remain primary. The browser waits at least thirty seconds before a supplementary owner POST, has at most one such request in flight, and starts no more than one per thirty seconds. It uses only server-offered, policy-eligible queued/expired/mid-cycle FAILED rows, with an additional live-cap check. It never receives CRON_SECRET or calls the internal tick.
- A display-only timeout marks the next observed lease expiry even if a status read stalls. It updates presentation only: no network call, claim or retry. Server observation time seeds initial rendering to avoid a time-boundary hydration discrepancy. Clock-derived labels remain advisory; SQL and transactional claim decide eligibility.
- READY grid refreshes are throttled to fifteen seconds during active work, with a final refresh when settled. READY is never inferred from original upload completion.

## Backend correctness audit

The existing final execution design in `gallery_processing_reliability_v1_plan.md` and the complete approved request were reviewed. No `(7)` filename exists; the final design supersedes the earlier alternatives. No execution-model redesign was made.

| Area | Actual evidence |
| --- | --- |
| Discovery | Photo/Event/Photographer joins derive the owner; ACTIVE/unblocked filters; live-event count `< 2`; shared eligibility; oldest createdAt then ID. |
| Claim | Photographer → Event FOR UPDATE; terminal boundary sweep first; live count before attempt increment; one conditional UPDATE, one returned token. |
| Cycles | FAILED at `attempts >= 3 AND attempts % 3 = 0` exhausted; 15/60-second updatedAt backoff for remainders 1/2; expired PROCESSING uses lease time. |
| Legacy rows | FAILED zero remains immediately eligible. Null-lease PROCESSING remains ineligible and inspection-only; no automatic reset was added. |
| Worker | One discovery/claim per pass. Claimed pipeline does not claim again. Empty/lost/full stop; finished claim or terminal sweep can earn one same-event continuation. |
| Fencing | Renewal/finalization/failure retain exact attempt token, PROCESSING state, matching event and an unexpired lease. Failure recording intentionally does not require parent locks. |
| Retry | Active owner, event restrictions and conditional exhausted FAILED transition checked under locks; clears lease/error, preserves attempts/keys; no storage deletion. |
| Counters | READY-only COUNT/SUM with null→zero; aggregate reconciliation inside accepted finalization; stale finalization does not write counters. Authorized page read holds Event only and acquires no subsequent Photographer lock. |
| Dispatch | Fixed-length digest comparison; missing-secret refusal; trusted configured origin; manual redirects; awaited three-second acceptance; upload commit survives failure. |
| Runtime/config | Both processing routes stay at 60 seconds; three R2 I/O deadlines stay at 45 seconds; existing Sharp settings/keys and daily cron remain unchanged. |

The backend corrections in this milestone concern error boundaries: arbitrary legacy error text is replaced before status JSON, initial client props and admin tooltip/rendering; processing metadata does not unnecessarily duplicate derivative keys; unexpected retry-action exceptions become fixed safe errors. Account/event guards and all processing algorithms/SQL were retained.

## Development database verification and resources

Before the first connection, local configuration was parsed in-process without printing values. DATABASE_URL and DIRECT_URL both matched the exact Seoul project `ctakeggqzevyvnijwayy`, approved pooler host, `/postgres` and approved ports 5432/6543. Neither identified Tokyo production. The normal build's effective `.env`/`.env.local` configuration was independently checked as development; originals/derivative bucket identifiers matched `gallery-storage-dev` and `gallery-public`. This verifies configured identifiers, not the IAM permission scope of a Cloudflare token.

Integration children received only the selected development database URLs, explicit test opt-in and synthetic R2 settings. The reusable runner validates its target before importing a database client or launching a suite. The worker suite additionally validates its own target before client/module initialization. The final runner preloads a test-only S3 guard; unmocked sends are refused before transport. Presigned delivery URLs are generated locally with synthetic credentials and never fetched.

Worker fixtures use two pre-generated random owner IDs; admin fixtures use five. SQL/model mutations and cleanup were inspected for ownership scope. An unsafe admin cleanup predicate selected all SYSTEM_CLI_BOOTSTRAP audit records; it was removed before the first admin execution and replaced by exact test-owner/target IDs. Fixture teardown uses the base test client; application AuditLog immutability remains enforced. No global deletion, truncation, reset, schema change or production mutation was performed.

An initial wrapper's four-minute limit interrupted workers after scenario 17. Its exact recorded owner IDs, plus the initial sandbox-denied run's planned IDs, were checked and cleaned with the guarded explicit-ID worker recovery command. Cleanup rejects non-worker-test email ownership. The complete rerun passed with no wrapper limit. Worker and admin teardown explicitly checked zero remaining test owners; other suites' scoped teardown hooks completed without error.

The first admin run exposed old live-storage assumptions in cases 14/15. Their deletion calls used synthetic account/bucket settings and were rejected; no real object mutation succeeded. Both cases now assert exact mocked DeleteObject keys and successful/failing command outcomes without network. A resulting leftover READY fixture within the failed run explained case 17's count mismatch; the suite-wide scoped teardown cleaned it. The corrected full rerun passed all 19 cases. Assertions were strengthened, not weakened.

## Database results

All worker scenarios passed against the verified development database:

| Scenario | Result | Coverage |
| --- | --- | --- |
| 1 | PASS | Suspended photographer cannot claim. |
| 2 | PASS | Blocked event cannot claim. |
| 3 | PASS | Suspension after claim rejects renewal. |
| 4 | PASS | Blocking after claim rejects renewal. |
| 5 | PASS | Suspension rejects finalization/counter changes. |
| 6 | PASS | Blocking rejects finalization/counter changes. |
| 7 | PASS | Superseded token cannot finalize or fail newer work. |
| 8 | PASS | Live lease cannot be reclaimed. |
| 9 | PASS | Expired mid-cycle lease can be reclaimed. |
| 10 | PASS | Expired attempt 3 swept without increment. |
| 11 | PASS | Expired renewal/finalization rejected; reclaim succeeds. |
| 12 | PASS | Complementary SQL expiry predicates; not exact equality against a stored millisecond column. |
| 13 | PASS | Independent-client simultaneous race has exactly one winner. |
| 14 | PASS | Failure recording survives parent restriction but rejects stale work. |
| 15 | PASS | Three simultaneous photos yield exactly two live leases. |
| 16 | PASS | Expired 4→5; expired 6→FAILED at 6. |
| 17 | PASS | Explicit exhausted retry preserves keys/token; next token 4. |
| 18 | PASS | Invalid states, other owner, blocked/suspended retry rejected. |
| 19 | PASS | Discovery/claim agree on both backoff windows across cycles. |
| 20 | PASS | Stale token cannot renew/finalize/fail attempt 5. |
| 21 | PASS | Wrong counters repaired; null/non-READY/empty semantics. |
| 22 | PASS | Accepted finalization repairs drift; repeated stale finalization changes nothing. |

Other verified development suites: authorization **5/5**, private derivative authorization **21/21**, historical reconciliation **13/13**, admin **19/19**. Combined database-backed total: **80 passed**. Delivery cases combine some named scenarios into one test, hence 21 tests through TC-22. Historical reconciliation includes copied earlier SQL and must not be mistaken for independent verification of the current revision-7 helpers. Current-helper evidence comes from the worker and admin suites.

## Local validation commands and outcomes

```powershell
node --test tests/processing-reliability.test.js tests/processing-frontend.test.js
node tests/gallery_v1_gate_2_regression_tests.js
node node_modules/typescript/bin/tsc --noEmit --incremental false
node tests/run-dev-integration.cjs phase2a-worker-concurrency.test.js
node tests/run-dev-integration.cjs phase2a-authorization.test.js
node tests/run-dev-integration.cjs private-derivative-delivery.test.js
node tests/run-dev-integration.cjs phase2a-reconciliation.test.js
node tests/run-dev-integration.cjs phase2b-admin.test.js
npm run build
git diff --check -- src tests docs/processing-reliability-v1-implementation.md
```

Results: **74/74 offline** (original 50 plus 24 frontend/security/lifecycle tests); **69/69 Gate 2**; **80/80 development DB tests**; TypeScript and scoped ESLint passed. JavaScript/CJS syntax and new-file whitespace checks passed. The normal project **Turbopack build passed**, including type generation and reported 16/16 generation steps. It initially could not download Geist/Geist Mono in the network sandbox; the approved network rerun succeeded. No font-source change or production configuration was used. The earlier synthetic webpack build is historical supplementary evidence and was not substituted for the normal build.

The full HEAD diff also reports the pre-existing two-space Markdown hard break at `current-state.md:13`; it was retained to preserve the existing documentation edit. The scoped source/test check and new text files are clean. One narrowly documented React purity annotation permits an intentional request-time timestamp in the authenticated async Server Component; client initial rendering uses that serialized timestamp instead of calling the clock during render. A scan of 24 normal-build static assets found zero selected sensitive configuration values and zero private-setting identifiers.

Scoped lint command:

```powershell
node node_modules/eslint/bin/eslint.js src/lib/processing.ts src/lib/processing-worker.ts src/lib/processing-policy.ts src/lib/processing-dispatch.ts src/lib/event-counters.ts src/lib/processing-status.ts src/lib/processing-poller.ts 'src/app/api/internal/processing/tick/route.ts' 'src/app/api/photos/[id]/process/route.ts' 'src/app/api/events/[id]/processing-status/route.ts' 'src/app/dashboard/events/[id]/actions.ts' 'src/app/dashboard/events/[id]/page.tsx' 'src/app/admin/events/[id]/page.tsx' 'src/app/dashboard/events/[id]/ProcessingDriver.tsx' 'src/app/dashboard/events/[id]/BulkUploader.tsx' 'src/app/dashboard/events/[id]/GalleryGrid.tsx' tests/processing-reliability.test.js tests/processing-frontend.test.js tests/phase2a-worker-concurrency.test.js tests/phase2b-admin.test.js tests/run-dev-integration.cjs tests/helpers/processing-loader.cjs tests/helpers/processing-ui-fixtures.cjs tests/helpers/no-storage-requests.cjs
```

Syntax checks:

```powershell
node --check tests/processing-reliability.test.js
node --check tests/processing-frontend.test.js
node --check tests/phase2a-worker-concurrency.test.js
node --check tests/phase2b-admin.test.js
node --check tests/run-dev-integration.cjs
node --check tests/helpers/processing-loader.cjs
node --check tests/helpers/processing-ui-fixtures.cjs
node --check tests/helpers/no-storage-requests.cjs
```

The offline harness loads actual TypeScript through dependency injection; it is not a real authenticated browser or HTTP deployment. Extracting the existing loader preserved all original 50 tests. Its shared Error constructor now models ordinary module behavior correctly rather than creating artificial VM error-realm mismatches.

## Visual verification

[Desktop](screenshots/processing-reliability-desktop.png), [390px mobile](screenshots/processing-reliability-mobile.png), [blocked event](screenshots/processing-reliability-blocked.png).

These screenshots render the actual ProcessingDriver with synthetic state fixtures and the normal build's CSS in headless Chromium. All browser network requests were blocked. All three viewports had zero horizontal overflow and the images were visually inspected. This verifies rendered layout; it does not prove authenticated action wiring or server-side processing on Vercel.

## Local manual testing and final cleanup — 26 November 2026

The operator reports that normal localhost upload and processing tests are complete. Read-only follow-up verified the approved Seoul development target before connecting and used a database-enforced read-only, repeatable-read transaction. The latest matching batch was distinguished by photo creation timestamps: all three requested photographs were READY after one processing attempt; its event contained 18 photos (17 READY, one PENDING), and both stored event counters matched READY records. These are point-in-time database observations, not independent verification of R2 object existence or content. No additional service requests were made during final cleanup.

The temporary development-only ten-upload override was removed. BulkUploader again permits four concurrent uploads in every environment; the server-side processing cap remains two. No processing algorithm, file-selection limit, validation, verification or retry behavior was changed.

Remaining manual verification limitations:

- The exact browser-tab closure time and queue state at that instant were not recorded. READY timestamps observed afterwards do not prove that processing completed after closure. Treat browser-independent completion as not conclusively demonstrated by this test; a future controlled check would need queued work and a recorded closure time before completion.
- Original transfer and upload verification still require the browser. Closing before PUT or verifyUpload completes can leave PENDING records. The observed PENDING status does not establish the cause or prove whether an original exists in R2. PENDING rows are not processing-eligible and are not failed processing attempts; they must not be counted READY or automatically reset. No pending fixtures, photos or events were deleted or modified.
- Counter verification compares READY rows and their recorded size columns; it is not an R2 inventory, HEAD or SHA-256 content check. The latest database snapshot was taken while the development server remained running and is not a guarantee about later state.
- Local results do not establish Vercel after()/handoff or cron delivery, the 60-second runtime budget, large-file memory/throughput, or every restriction/retry/interruption scenario in the reference checklist below. No such additional tests were run during this cleanup.

## Manual development reference checklist

The original checklist below is retained for future verification. Its presence does not imply that every scenario was executed; the recorded manual observations and limitations are above.

1. With separately approved development R2 fixture use, verify the local server-only CRON_SECRET and trusted internal origin, then sign in through the normal application. Confirm missing/wrong internal bearer rejects and a valid request returns 202. Never place the secret in a browser or URL.
2. Create a disposable event and upload a small valid JPEG through the existing uploader. During transfer, confirm file progress is distinct from the processing panel. After verification, confirm UPLOADED/queued is not counted READY. Add another file while processing and verify the denominator increases without crediting the new file as READY.
3. Once all originals are uploaded/verified, close every photographer event tab. Inspect the known fixture through the admin detail page or a scoped read-only DB query; admin inspection does not dispatch work. Confirm READY and both derivatives without reopening the photographer page. This local check still does not establish the Vercel 60-second budget.
4. For a failure-only fixture, upload deliberately invalid JPEG bytes with a JPEG filename/MIME in a disposable development event. Allow three failed attempts through normal triggers; observe 15/60-second eligibility windows, monotonic attempts and the exhausted control. Click twice quickly: only one retry request should be submitted. Expect acceptance, not READY; the next claim must use token 4. Do not corrupt a real photograph, reset tokens or change shared credentials to force failure.
5. Suspend the test owner or block only its disposable event through the existing admin service/UI. An already open page should display the restriction, stop automatic checks, and disable/hide retry. Re-enable through existing admin controls; foreground or refresh status. Direct suspended dashboard access remains governed by the existing active-account guard.
6. Test a disposable expired mid-cycle lease and an invalid/null-lease fixture using the already audited test setup. Expired work must be interrupted/recoverable; null leases must remain inspection-only. No automatic reset is allowed. Perform fixture changes only when no live worker can own them.
7. Verify counter drift/null/empty semantics using the passing DB scenarios and compare current READY rows with dashboard/admin display. Do not introduce writes on public galleries.
8. Navigate away during a pending read/retry and hide/restore the tab. Verify no stale component update, overlapping status GET, internal tick from the browser or rapid repeated processing POST. Use a large synthetic event to check filters/pagination and Show more READY without thousands of rendered rows.
9. Retain exact fixture account/event/photo IDs. Any subsequent fixture cleanup must be separately scoped, after workers stop and leases expire, using approved operator procedures. No global scan/delete or new storage cleanup endpoint is supplied.

## Deployment checklist — operator only after final review

- Review the combined uncommitted backend/frontend diff. Preserve pre-existing edits; `current-state.md` and the admin test already had unrelated pending changes and require hunk-aware review. Stage only approved files/hunks. Commit and push directly on `main` only after approval; no benchmark branch, Preview requirement or cherry-pick.
- In Vercel's production environment, configure a strong **CRON_SECRET** and private **PROCESSING_INTERNAL_ORIGIN** pointing to the final canonical application origin. If origin is omitted, verify **NEXTAUTH_URL** is a root HTTPS origin that responds directly. No path, query, credentials or redirect. Do not use NEXT_PUBLIC variables. Verify presence/target through safe operator checks without displaying values.
- Preserve existing production DATABASE_URL/DIRECT_URL, strict TLS/certificate settings, NEXTAUTH_SECRET, and R2 account/credential/bucket configuration. There are no new schema changes or dependencies. Automated integration suites must always remain development-only.
- Verify canonical-origin routing/firewall/deployment protection accepts authenticated server handoffs and the Vercel cron bearer. Do not weaken authentication to solve a routing problem. Local CRON_SECRET absence was recorded during the initial implementation milestone; current local and live configuration values were not inspected during final cleanup. No environment values were changed.
- Retain `maxDuration = 60`, 45-second R2 deadlines and one daily `0 3 * * *` cron. Hobby execution is nominally during 03:00–03:59 UTC / 08:30–09:29 IST. Delivery, prompt retry and same-day completion are not guaranteed.
- After deployment, perform an operator-approved disposable normal-application smoke test: upload complete → close photographer tab → READY/derivatives/counters; expired/exhausted recovery; manual retry acceptance; blocked/suspended refusal; original-download/private-derivative behavior. Inspect sanitized outcome/stage logs. No production DB test scripts or schema operations.
- Measure small/large original download, Sharp, each derivative PUT, DB/total time and memory for one/two concurrent photos. These remain unmeasured in Vercel. Three nominal 45-second I/O deadlines plus CPU/database work can exceed sixty seconds; the operator already accepts this development-stage risk. Do not silently change limits.
- If rollback is needed after attempts exceed three, review a token-compatible version. The old lifetime-three-attempt code can strand those rows. Never reset attempts; code rollback does not revert records, leases or objects. No new destructive orphan cleanup was implemented.

## Remaining gates

No source implementation item is intentionally left incomplete. Real development SQL, local frontend behavior and operator-reported localhost manual testing are verified only to the extent described. Exact closure-relative completion, independent R2 content/delivery verification, remaining authenticated retry/restriction scenarios, Vercel handoff/cron behavior, large-file throughput and memory remain verification gaps. The point-in-time database observations, screenshots and mocked tests must not be presented as substitutes for those checks. No claim of guaranteed processing reliability is made.
