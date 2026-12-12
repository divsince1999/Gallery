# Gallery — Current State

_Last updated: 2026-12-12_

## Product Overview
White-label, ad-free photo gallery platform for Indian wedding, event, and portrait photographers.
- **V1:** Photographers upload event photos, brand the gallery, and deliver a client gallery with single-photo original downloads, a shareable link, WhatsApp share, and a QR code.
- **Admin V1:** Internal portal for photographer suspension, event blocking, and an immutable audit log.

## Current Version
**Commercial Readiness V1, deployed for restricted personal testing**

Production application: `https://gallery-peach-gamma-87.vercel.app`

Active production deployment: `dpl_DuGAKK92w8gXW6jxRmRqrueoSofp` ([Vercel](https://vercel.com/divyang-pipaliyas-projects/gallery/DuGAKK92w8gXW6jxRmRqrueoSofp)). Compatible staged recovery: `dpl_7RrBg5PxWcDVTMY7B66xZj3UCtoR` ([Vercel](https://vercel.com/divyang-pipaliyas-projects/gallery/7RrBg5PxWcDVTMY7B66xZj3UCtoR)). Both were built from frozen commit `52bee1a25314ed651566cf2b0d78ce7e5e70a836`, tree `c9abaf4afa491308000dcbaf0d039266279eaca2`. The deployment uses that application commit, not the later documentation-only closure. Vercel Git integration remains disconnected.

### Commercial Readiness V1 Task 7.2 — complete, operator-only access

- The restricted rollout verified closure of all six historical/public URLs, disabled the legacy Vercel cron, and found no legacy invocations or active processing leases at cutover. A fresh encrypted production backup passed isolated local restoration before all four reviewed migrations were applied and verified. See the [execution checkpoint](docs/commercial-readiness-v1-release-preparation.md#task-72-execution-checkpoint).
- Both production R2 buckets passed the public-access check after the derivatives development URL was disabled. Write fencing is enabled for new events; closed signup and production quotas remain in place. All three aliases point to the compatible primary, and the three incompatible deployments were retired before allowing the verified operator egress onto the canonical host. The exact app-authenticated processing callback is the only network-gate exception. Cron remains disabled. No commercial access or plan change was authorized.
- The production smoke verified closed signup, administrator admission, guest password protection, authenticated thumbnail and WebP preview from signed private R2, original download byte equality, account recovery and old-session denial, and fenced event deletion. Cleanup found zero synthetic account, event, and photo rows. The three zero-byte R2 markers and audit evidence are intentionally retained. See the [release closure](docs/commercial-readiness-v1-release-preparation.md#task-72-restricted-release-closure).

### Commercial Readiness V1 Task 7.1 — frozen release candidate and preparation

- Consolidated application commit `52bee1a25314ed651566cf2b0d78ce7e5e70a836` (tree `c9abaf4afa491308000dcbaf0d039266279eaca2`). The [release preparation report](docs/commercial-readiness-v1-release-preparation.md) records verification, migration hashes, the three incompatible deployments and the bounded cutover. The [operator decision sheet](docs/commercial-readiness-v1-pilot-decisions.md) remains unpublished policy.
- This preparation step did not modify production. The subsequent cutover is recorded separately above.

### Commercial Readiness V1 Task 6.1 — account security and recovery

- Photographers can change their own password. Active administrators can issue a verified photographer a 30-minute, single-use recovery code without lifting a suspension. Both flows revoke old account sessions through a live PostgreSQL revision check and leave client gallery credentials separate.
- The additive migration and [account recovery report](docs/photographer-account-recovery-v1.md) record compatibility, verification, supervised initial credential handoff and production ordering. Older JWTs require re-login; a release must not leave older unversioned readers or writers reachable.

### Commercial Readiness V1 Task 6 — landing page and onboarding

- The homepage explains branded, mobile and password-protected delivery. A public synthetic sample reuses the client viewer without reading real gallery data. The photographer dashboard guides the first event using existing state.
- Pricing, privacy, terms and consolidated production release steps are documented in the [Task 6 report](docs/photographer-experience-v1.md). Draft policies are not published; administrator-assisted recovery is a separate Task 6.1 development change.

### Commercial Readiness V1 Task 5.1 — storage write fencing

- When `GALLERY_FENCED_STORAGE_WRITES=1`, newly created events use create-only original and versioned derivative writes. Deletion verifies empty write-blocking markers at their keys, then removes the event and releases one slot. The markers remain so older requests cannot restore content or reuse keys.
- Legacy writer history still holds deletion pending; wait-based promotion is not supported. Retire old writers and exclude markers from lifecycle deletes before a separate rollout. See the [storage fencing report](docs/event-storage-fencing-v1.md).

### Commercial Readiness V1 Task 5 — safe deletion lifecycle

- Owners can request irreversible deletion and retry scoped cleanup. Deletion immediately closes app access, revokes gallery sessions and blocks new writers. The event still counts until its R2 prefixes are verified empty and its rows are atomically removed.
- Existing PUT and worker authorizations lack definitive physical settlement evidence. Events with writer history remain deletion pending, even after expiry; automatic completion is limited to events without recorded application writers. See the [event deletion report](docs/event-deletion-v1.md) for the development migration, verification and next step.

### Commercial Readiness V1 Task 4 — controlled pilot access

- Default account allowance is three retained events. A photographer-row lock serializes the count and creation; all owned events count regardless of publication, expiry or administrative block. Existing above-limit accounts keep their events and access.
- Public photographer signup is closed by default. An active administrator can admit a photographer and record the admission atomically in the audit log. Existing logins and client gallery access are unchanged. No migration was needed.
- See the [controlled pilot implementation and verification report](docs/photographer-pilot-access-v1.md). Verified permanent event and object deletion is the next task.

### Commercial Readiness V1 Task 3 — event upload quotas

- Event upload registration enforces configurable defaults of 10 GB in original bytes and 3,000 registered photos under the existing parent-row locks. Pending, failed and abandoned registrations retain capacity; retries and duplicates do not reserve capacity again.
- Presigned original PUTs bind Content-Length as well as MIME and the create-only condition. HEAD verification and existing retry behavior remain in place. The event dashboard displays committed, reserved and available original capacity without changing READY-only operational storage accounting.
- No migration was needed. Per-account aggregate exposure remains a separate pilot gate. See the [event quota implementation and verification report](docs/event-upload-quotas-v1.md).

### Commercial Readiness V1 Task 2 — private gallery access

- New events recommend a gallery password; existing events remain link-accessible unless the owner opts in. Clients unlock a protected gallery without creating an account. The existing link, WhatsApp sharing and QR code are unchanged and do not include a password.
- Gallery pages, thumbnails, previews and originals enforce the same access decision. Browser sessions last at most 24 hours and are revoked for access-setting changes, unpublication, or administrative blocking. Password verification is rate-limited through PostgreSQL.
- The additive migration was first verified in Seoul development; Task 7.2 applied it in production. See the [private gallery access report](docs/private-gallery-access-v1.md) for implementation and remaining pilot limits.

### Commercial Readiness V1 Task 1 — product audit

- Product homepage, responsive photographer navigation, clearer first-event and Brand Kit workflows, and owner-only event editing are in the development working tree.
- Publication now requires a ready photo and an unexpired event. The owner and client see expiry in IST. Sharing explains that anyone holding the link can view and download; expiry and unpublishing stop new access but do not delete photos or recall copies.
- The client viewer now offers keyboard-accessible photo controls, preview loading/retry, and guidance when a gallery link is unavailable. Private object delivery, admin restrictions, schema, upload and processing mechanics, and production TLS enforcement were not changed.
- This supports supervised walkthroughs with synthetic or explicitly approved non-sensitive material, not sensitive client delivery or unattended self-service. See the [product experience audit](docs/commercial-readiness-v1-product-audit.md) for verification, evidence, and pilot gates.

### Database and Dashboard Performance V1 milestone closed on 6 December 2026

- Optimized database access for upload actions, processing-status polling, and the owner event dashboard. Counter reconciliation continues to use the event lock and the worker retains lease fencing. Production schema and migrations were unchanged.
- The validated recovery deployment is `dpl_3ZPBJk21Chw6d3bj1eicefc9FCpt`. Its byte-exact commit `4b712fa008db6cb4278a3bd898bca96d6df74a81` is published on GitHub `performance-v1/recovery`. Both candidates passed strict TLS, pinned CA, read-only Prisma `READ COMMITTED`, and native Sharp JPEG-to-WebP verification. The temporary probe expired at 21:20:03 IST and returned HTTP 404 after promotion.
- The release updated Next.js to 16.4.6, Sharp to 0.35.6, and `source-map-js` to 1.3.0. The recorded production-only dependency audit cleared the one critical and two high findings in the baseline. The full audit still recorded one high and seven moderate findings in tooling dependencies.
- Seven obsolete writer deployments were removed and verified unreachable. The time-based drain elapsed and the operator confirmed direct legacy R2 transfers had settled. All three production aliases and the active processing cron point to the optimized deployment.
- Production smoke testing verified login, the dashboard, event creation, registration, direct upload, verification, one READY photo, the displayed storage counter, both WebP derivatives, public gallery publication, and an original download with matching SHA-256. The photo reached READY in **21.6 seconds from file selection** in this single functional smoke. The synthetic event `fbfff8be-7f3a-4387-b578-8844f3c9d7db` and photo `542ab537-1bb6-47ef-8997-0a925fcf3cf3` remain private in `DRAFT`, with public access denial verified after unpublishing.
- In the two paired seven-image development runs, median workload status requests went from 11.94 s to 7.97 s, and median event refreshes from 5.12 s to 3.66 s. The controlled production comparison was deferred, so quantified production improvement remains unverified.

### Upload Reliability V1 milestone closed on 28 November 2026

Uploads verify storage before retransmitting after an ambiguous failure. Originals use create-only conditional PUT. Each cycle allows three attempts with default backoffs of 2 and 5 seconds, and manual Retry starts a new cycle after exhaustion. A 60-second inactivity watchdog resets when uploaded bytes increase, and verification HEAD has a 15-second deadline. The uploader displays structured errors with recovery instructions. **Check upload** can recover an interrupted `PENDING` photo from an existing original or offer **Select original** when storage confirms absence. Reselection preserves the photo ID and original key and replaces a stale failed queue item for the same upload. Recognized transient Prisma errors can retry registration or verification. Upload transactions use a 5-second acquisition wait and a 15-second execution timeout.

Validation passed 76 upload reliability tests, 78 processing regression tests, 18 admin and diagnostic tests, and 69 Gate 2 regression checks. TypeScript, scoped ESLint, and the isolated offline production build passed. All planned local manual recovery scenarios passed. Development Chromium and R2 checks confirmed conditional PUT enforcement and unchanged SHA-256 and metadata after a rejected overwrite. Development recovery fixture cleanup was verified.

In production, the seven-photo bulk upload passed. The operator verified automatic network recovery with the same original object ID and eight READY photos. The production URL signed `content-type;host;if-none-match`, a browser PUT with different image bytes against a disposable original returned HTTP 412, and the CORS preflight returned HTTP 204. An independent production SHA-256 and metadata comparison was outside the test, and the production disposable test data remains in place. See the [Upload Reliability V1 verification and rollout record](docs/upload-reliability-v1-original-overwrite-protection.md).

### Processing Reliability V1 milestone closed on 27 November 2026

Server-side tick handoff and continuation, a cap of two live leases per event, monotonic retry cycles, READY counter reconciliation, and the photographer retry UI are deployed. Automated validation passed 74 offline tests, 69 Gate 2 regression checks, and 80 development database tests (including all 22 worker scenarios). TypeScript, scoped linting, and the Turbopack build also passed.

The operator observed production processing of photos up to 40 MB and confirmed processing continued with the browser closed, supported by Vercel READY outcome logs. The exact invocation start time relative to tab closure was not captured. Two tick durations, 13.26 s and 15.94 s, likely represent processing invocations, with no exact photo correlation. Maximum observed function-instance memory was 609 MB of 2,048 MB. Manual original upload retry recovered an `ERR_CONNECTION_RESET` failure.

The local manual processing retry moved from attempt 3 to 4 and reached READY. The original stayed unchanged, the derivative keys matched attempt 4, the lease cleared, and both counters matched READY data. The disposable fixture was cleaned up. The daily recovery cron is registered and Active. Actual scheduled execution remains unverified.

See the [Processing Reliability V1 deployment at `2d12d07`](https://vercel.com/divyang-pipaliyas-projects/gallery/F2Pyu4aLxQo96kDenGMvbNvP9MjQ), the [implementation handoff](docs/processing-reliability-v1-implementation.md), and the [verification record](docs/processing-reliability-v1-frontend-verification.md) for evidence and remaining checks. The isolated Preview benchmark remains shelved.

---

## Status by category

### Completed and production-verified
- Core photographer signup, login, brand kit, event create, direct-to-R2 upload, branded public gallery, single-photo original download, link / WhatsApp / QR share.
- Production database migration `20261030000000_admin_v1_foundation` applied on Tokyo Supabase (`hzwyxlkkjnchptsmuzmw`) and confirmed by the operator.
- Admin V1 routes deployed. Production `/admin` is served by this commit. The earlier 404 was the previous `origin/main` commit `e6b270b`, which had no `src/app/admin`.
- The authorized production administrator was promoted. The promotion transaction committed an `ADMIN_PROVISIONED` audit row. Local dashboard checks of the admin UI succeeded after deployment.

### Implemented, with automated tests, not separately re-certified in this production pass
- Private derivative signing for public gallery, photographer dashboard, and admin inspection. The code is in the deployed commit and has a local test suite. This baseline does not record a fresh production browser pass of blocked-event and suspended-account image denial.
- Worker lease fencing, retry-cycle boundaries, and storage-counter reconciliation are covered by offline and development database tests. The exhausted-cycle retry has a local manual pass. Its production UI path has yet to be exercised.

### Known limitations
- Intermittent network failures can still exhaust an upload cycle. Interrupted `PENDING` records can be recovered manually. Automatic stale `PENDING` cleanup and resumable multipart uploads remain deferred.
- Large-scale production upload performance remains untested. Database-dependent response latency remains a concern for registration, verification, and dashboard status requests. If a verification commit succeeds but its acknowledgement is lost, existing recovery may pick up an `UPLOADED` photo later.
- The seven identified historical writers were retired during the Performance V1 cutover. Their legacy upload URL and transfer drainage was verified before promotion.
- The npm `cache-dir` and `allowScripts` warnings remain maintenance items.
- Production processing reliability at scale and the production manual processing retry remain untested. Both processing routes retain the 60-second execution limit. Retry scheduling is best effort and actual execution of the daily recovery cron remains unverified.
- [Vercel classifies Cron Jobs as legacy](https://vercel.com/docs/schedules/cron-jobs) and confirms that [existing jobs continue to work](https://vercel.com/changelog/vercel-schedules-is-now-in-public-beta). Evaluate a future migration to Vercel Schedules using the [migration guide](https://vercel.com/docs/schedules/migrate-from-cron-jobs).
- Duplicate detection uses `fileName` and `fileSize` within one event. Matching filename, size and MIME type establish metadata compatibility. Content equality requires a byte comparison or a content hash.
- The public gallery and the photographer event page load the whole photo list in one query. Admin lists use offset pages. A large gallery pays that cost on every view.

### Deferred V2
From `Photography Platform — V1 & V2 Product Scope.md`: client favorites and selection, comments, approval, a separate client portal, AI face search, video, CRM, invoices, subscriptions, affiliates, team accounts, archive/restore, and a profitability dashboard remain deferred. The original V1 plan excluded ZIP / download-all, which is also absent. Gallery passwords were originally deferred but are now implemented in development by Commercial Readiness V1 Task 2.

### Repository publication

Both byte-exact commits were published atomically on 6 December 2026 after Gallery's Vercel Git link was disconnected. The link remains disconnected. Remote refs, deployment inventory, all three aliases, the processing cron, and the checked production settings were verified after the push. The milestone documentation is recorded separately from the validated application commits.

---

## Architecture

- Next.js 16.4.6 App Router in production, React 19.2.8, TypeScript strict, Tailwind CSS v4
- NextAuth.js v4.24.15 credentials and bcryptjs
- Prisma 5.22.0 through `src/lib/db.ts`
- PostgreSQL on Supabase
- Cloudflare R2 through the AWS SDK
- Sharp 0.35.6 on the production server: 2048px WebP preview, 480px thumbnail
- `qrcode` for share images

The early implementation plan described client-side processing and public CDN delivery of web and thumb objects. The code no longer does either. Processing is server-side Sharp. Derivatives are private objects returned through short-lived signed URLs.

### Databases
| Environment | Region | Project | Host | Use |
| :--- | :--- | :--- | :--- | :--- |
| Development | Seoul | `ctakeggqzevyvnijwayy` | `aws-0-ap-northeast-2.pooler.supabase.com` | Local `.env` |
| Production | Tokyo | `hzwyxlkkjnchptsmuzmw` | `aws-0-ap-northeast-1.pooler.supabase.com` | Live app and the applied migration |

The production app uses the Tokyo transaction pooler on port `6543`. In Vercel Production, `src/lib/production-database.ts` validates the existing database binding, enforces `sslmode=require&sslcert=prod-ca-2021.crt&sslaccept=strict` in memory, and checks the CA digest before `src/lib/db.ts` passes the resulting URL to Prisma via `datasourceUrl`. This leaves the protected binding intact and rejects invalid production configuration. The certificate is `prisma/prod-ca-2021.crt` (SHA-256 `700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7`). Prisma resolves the relative certificate name from the `prisma/` directory. Operator-controlled migrations use the separate strict-TLS `DIRECT_URL` on session-pooler port `5432`.

### Object storage
Originals and derivatives live in R2. The operator confirmed these bucket names. Both environments use the same Cloudflare account, with separate buckets.

| Environment | Private originals | Derivatives |
| :--- | :--- | :--- |
| Development | `gallery-storage-dev` | `gallery-public` |
| Production | `gallery-originals-prod` | `gallery-derivatives-prod` |

Object keys in the current code:

- Originals, written at upload: `events/{eventId}/originals/{photoId}` (`src/app/dashboard/events/[id]/actions.ts`).
- Web preview, written by `processPhotoCore()`: `events/{eventId}/web/{photoId}_a{attempt}.webp`.
- Thumbnail, written by `processPhotoCore()`: `events/{eventId}/thumbs/{photoId}_a{attempt}.webp`.

`attempt` is the fencing value of `processingAttempts` after the claim increments it. Older notes that omit `_a{attempt}` do not match `src/lib/processing.ts`.

The SDK still reads the derivative bucket from `R2_PUBLIC_BUCKET_NAME`. That name is historical. `signDerivativeKey()` in `src/lib/derivatives.ts` issues a 60-second presigned GET with `Cache-Control: private, no-store`. It does not publish a stable CDN URL.

Authorization happens before signing:

- Public: `GET /api/gallery/[publicId]/photos/[photoId]/view`. The event must be published, unblocked, unexpired, and owned by an `ACTIVE` photographer. The photo must be `READY`.
- Dashboard: `GET /api/events/[id]/photos/[photoId]/view`, owner and active photographer.
- Admin: `GET /api/admin/events/[id]/photos/[photoId]/view`, so an administrator can inspect a blocked event without a public link.

Original downloads stay on `GET /api/gallery/[publicId]/photos/[photoId]/download`: a short-lived presigned GET with `Content-Disposition: attachment`.

Public gallery pages still return 404 for missing, draft, blocked, expired, or suspended-owner events.

---

## Admin V1

Routes under `src/app/admin`:

- `/admin`
- `/admin/photographers` and `/admin/photographers/[id]`
- `/admin/events` and `/admin/events/[id]`
- `/admin/audit-logs`

`src/app/admin/layout.tsx` is the admin sidebar. It is in commit `90af926`. `requireAdmin()` in `src/lib/auth-guards.ts` re-reads `role` and `status` from PostgreSQL. Unauthenticated visitors go to `/login`. A non-admin goes to `/dashboard`. A suspended account goes to `/suspended`. There is no `getAdminSession()` function; older notes that named one were wrong.

Mutations go through `src/lib/admin-service.ts`: `blockEvent`, `unblockEvent`, `suspendPhotographer`, `reactivatePhotographer`. Each update and its `AuditLog` insert share one transaction. The Prisma client in `src/lib/db.ts` rejects `AuditLog` update and delete. The provisioning CLI uses its own `PrismaClient`, not that extended client. Its insert is create-only.

Production provisioning used `scripts/provision-admin.js` against the Tokyo session pooler. It promoted the authorized administrator and committed the audit row. Development-only helpers `scripts/dev-promote-secondary-admin.js` and `scripts/dev-restore-secondary-account.js` are not the production path.

Migration `prisma/migrations/20261030000000_admin_v1_foundation/migration.sql` remains pinned at SHA-256 `cf1d4ccb27393eab253c9d071e09b20c841938a3cdb8621715833ef5b193a56a`. It added photographer `role` / `status`, event block columns, photo processing leases, and `AuditLog`. It is applied in production. `run-gallery-prod-migration.ps1` is the operator script that applied it. Do not edit the migration file.

---

## Processing, uploads, and galleries

Upload verification makes the photo `UPLOADED` and requests an authenticated server tick. Each tick accepts the request and processes at most one photo through `after()`, then can hand off to another tick. The browser observes progress and provides supplementary recovery. The two-live-lease cap applies per event. Both processing routes have a 60-second execution limit.

The bulk uploader can retry original transfers using verification-first recovery. The separate **Retry processing** control requeues an exhausted `FAILED` photo without uploading the original again. Upload and processing cycles each allow three attempts. The processing lease and the monotonic attempt token fence finalization.

`photoCount` and `storageBytes` are reconciled from READY rows in the same transaction that marks a photo `READY` (`src/lib/processing.ts`). Authorized dashboard and admin detail reads also reconcile stored counters. Failed and abandoned photos contribute neither a READY count nor READY storage.

Duplicate registration locks on `fileName` and `fileSize` for that event. It can reuse a matching `PENDING` row or acknowledge an already verified row. Two different files can share a name and size. The same bytes under another name are stored again.

`/gallery/[publicId]` loads every `READY` photo, ordered by `createdAt`, with no page size. The dashboard event page loads every photo for that event the same way. Admin photographer, event, and audit pages use offset pagination from `src/lib/pagination.ts`. A large public gallery therefore sends the full photo list and then signs derivative URLs as the client displays them.

---

## Processing reliability investigation (historical planning baseline)

The deployed implementation and verification results are recorded above. This section retains the earlier design and development measurements.

`docs/gallery_processing_reliability_v1_plan.md` and `docs/gallery_processing_reliability_v1_pre_implementation_check.md` are the historical design and pre-implementation records. The feature shipped with no database migration.

The plan keeps PostgreSQL as the queue. A tick route returns 202 and registers `after()` on that same invocation. Nested `after()` does not start a new invocation or reset `maxDuration`. Continuation is a new tick request only after a claimed photo or a terminal lease sweep that still has another eligible photo. Cron is best-effort recovery, not a guarantee. Attempt numbers stay monotonic. At most two live leases per event are counted inside the existing event row lock. There is no global cap. Backoff of 15 seconds and 60 seconds only decides whether a `FAILED` row is eligible. It does not schedule a later run. A durable `FAILED` row is not a promised future invocation.

The process route still exports `maxDuration` of 60 seconds. One photo's download, Sharp, and two uploads share that budget. The local timings below are from the development machine. They are not a Vercel measurement. A large original already used about 43 seconds locally, so a slower function-to-R2 path can cross 60 seconds.

### Development benchmark, 2026-11-21

`scripts/dev-processing-benchmark.js` ran against Seoul development and the development buckets. It created temporary `benchmark_` records, processed four photos through `processPhotoCore()`, and cleaned those records and objects up. All four reached `READY`. Cleanup completed. The script was not left running.

Fixtures in `benchmark-fixtures/`:

| Fixture | Bytes | Dimensions |
| :--- | ---: | :--- |
| `small.jpg` | 2,959,854 (2.82 MiB) | 3280 × 2460 |
| `large.jpg` | 47,362,500 (45.17 MiB) | 1000 × 1000 |

The large file is about 47 bytes per pixel. Its download cost follows the byte size. Its Sharp cost follows the pixel count, which is why Sharp was faster on the large file than on the small one.

Individual runs:

| Operation | Small | Large |
| :--- | ---: | ---: |
| Download | 2405.7 ms | 27939.9 ms |
| Sharp | 474.6 ms | 236.2 ms |
| Web upload | 3884.1 ms | 3754.1 ms |
| Thumbnail upload | 799.5 ms | 996.2 ms |
| Claim | 2252.7 ms | 2202.3 ms |
| Lease renewal | 1865.6 ms | 2062.8 ms |
| Finalization | 2195.2 ms | 2196.3 ms |
| Total | 15678.1 ms | 42878.7 ms |

Large download split: response headers 398.3 ms, body consumption 27541.6 ms, about 1.64 MiB/s for the body. Claim, renewal, and finalization stayed near 2 seconds for both file sizes. Those timers cover the whole interactive Prisma transaction, including its callback and commit, not database execution time alone. Two concurrent photos on the same event serialized on the photographer and event `FOR UPDATE` locks. Concurrent claim times were 2215.4 ms and 4470.8 ms. Combined concurrent peak RSS was 349 MB.

Local `.env` uses the Seoul session pooler on port 5432 with `pgbouncer=true`. That is the database the benchmark used.

### Diagnostics prepared, not run

- `scripts/dev-r2-download-diagnostic.js` looks for an existing `READY` original of 40–50 MiB and streams it three times. It stopped because no such object remained after benchmark cleanup. It does not upload.
- `scripts/dev-r2-download-fixture-diagnostic.js` is the replacement. It uploads `--large`, creates one temporary photographer, `DRAFT` event, and `READY` photo, streams that original three times, then deletes only that run's keys and rows. Not executed.
- `scripts/dev-db-latency-diagnostic.js` times `$connect`, one `SELECT 1`, and one interactive transaction of six `SELECT 1` statements on a separate Prisma client. It does not write rows. Not executed.

Do not treat the 1.64 MiB/s figure as an R2 service limit or as the Vercel rate until one of the download diagnostics is run and compared. Do not treat the 2 second transactions as slow SQL until the database diagnostic separates round trips from statement execution.

---

## Historical notes worth keeping

- Gate 2 revision 5.2 of `run-gallery-prod-migration.ps1` is the script that was cleared for production: checksum check, 69-test preflight, Tokyo target guard, strict TLS, session-pooler migrate, and a read-only verifier. The migration is no longer pending.
- An earlier `migrate deploy` reported Prisma `P1001` against port 5432. A later operator run applied and verified the migration. The provisioning CLI then failed closed on URL identity and on a separate `P1001` until the session-pooler URL was set correctly. Those failures did not write the promotion.
- The first production deploy of `main` did not include `src/app/admin`, so `/admin` returned `X-Matched-Path: /404`. Pushing `389e11a` deployed the portal.

Local test files still present: Gate 2 regression, phase 2A authorization, reconciliation, worker concurrency, phase 2B admin, and private derivative delivery. This document does not restate old pass counts as a fresh run.

---

## Agent boundaries

- Do not run `prisma migrate deploy`, `prisma db push`, or `prisma migrate reset`.
- Do not edit `prisma/migrations/20261030000000_admin_v1_foundation/migration.sql`.
- Do not provision or change production administrators unless the operator asks.
- Do not print database URLs, passwords, or tokens.
- Next.js 16 `params` and `searchParams` are Promises. Server Components stay the default.
- The Next.js block in `AGENTS.md` stays intact.
