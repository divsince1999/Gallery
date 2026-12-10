# Commercial Readiness V1 Event Upload Quotas

> Screenshot evidence is retained locally and excluded from the release commits.

**Task 3 · 9 December 2026 · Development only**

Each event has **10,000,000,000 original bytes (10 GB)** and **3,000 registered photos** by default. These are provisional pilot limits, not prices or account entitlements. Operators can configure `GALLERY_EVENT_MAX_ORIGINAL_BYTES` and `GALLERY_EVENT_MAX_PHOTOS` in the server environment. A client cannot override either value. File validation still permits JPEG, PNG and WebP originals up to **50 MiB** each.

## What counts against the allowance

| Measure | Source and meaning |
| --- | --- |
| Registered usage | Sum of `Photo.fileSize`, with one slot per photo row. Includes pending, abandoned and failed records. The database uses exact integer accounting, not client-visible rounded values. |
| Reserved originals | Registered bytes for rows that have not reached an upload-verified state. A failed or interrupted upload does not free its reservation. |
| Committed originals | Registered bytes for rows with an original key in `UPLOADED`, `PROCESSING`, `READY`, or a `FAILED` state following a processing claim. Committed here means the app recognizes the original as verified; it is not a live R2 object inventory. |
| Generated derivatives | Web and thumbnail bytes are not charged against the original allowance. Their recorded sizes remain available for READY accounting. |
| READY operational storage | Existing event and admin counters count READY photos and sum their recorded original, web and thumbnail sizes. Pending and failed rows do not change that definition. |

Before this change, registration validated submitted file metadata and deduplicated rows, but did not budget across the event. A presigned PUT bound the content type and create-only condition, not size. The authoritative R2 HEAD happened after the direct upload. A size mismatch was rejected from processing, but HEAD alone could not prevent storage acceptance.

## Registration and storage enforcement

The upload action still locks **Photographer → Event**. With the event locked, its guarded INSERT checks both the total registered bytes plus the new file and the registered row count, creates the pending row only if both fit, and signs before committing. Exact limits are allowed. Competing requests see each other's committed reservations under the existing lock. A rejected new file receives no key or signed URL. The rejection states whether count or bytes prevented admission; when both would block the file, the count is reported first.

Duplicate registration and recovery use the existing row and do not spend new capacity. A verified duplicate is acknowledged, and a matching pending row can receive a fresh URL, even at or over quota. Existing over-limit events remain readable, publishable if otherwise allowed, and downloadable. Processing retries still work on their original rows. No automatic release or deletion was added.

The direct S3-compatible PUT signs **Content-Length**, **Content-Type** and **If-None-Match: \***. Chromium supplies its generated Content-Length from the file body; application JavaScript still sets only the content type and conditional header. The server refuses a presigner result missing any required binding. R2 HEAD still independently verifies actual size and MIME before advancing a pending photo. Verification-first retry, strict HTTP 412 handling and original immutability remain in place. See Cloudflare’s [presigned URL documentation](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) and [conditional write semantics](https://developers.cloudflare.com/r2/api/s3/conditional-operations/).

## Photographer dashboard

The event displays its original allowance, committed and reserved bytes, available storage, and used photo slots, with a warning at 90% of either limit or when a limit is reached. Capacity values include an exact byte label; available storage never displays below zero. The dashboard refreshes the usage snapshot when its upload batch settles. Selected files remain visible by name: quota rejections explain what did not fit, while admitted files continue and remain recoverable. The admin event view labels its unchanged totals as READY photo storage.

## Verification and screenshots

- **Real PostgreSQL:** two independent Prisma clients raced for the last bytes and for the last photo slot, with exactly one admission in each race. The same registration action used by the app also admitted exact limits, denied new rows at and over quota, kept pending and failed reservations, reused duplicates and recovered a matching row at capacity. Independent events and cross-account rejection were verified. The suite confirmed its temporary rows were absent after cleanup.
- **Real development R2:** the app URL signed `content-length;content-type;host;if-none-match`. A wrong-length Chromium XHR surfaced a network error (status 0); an independent request with the same authorization returned **HTTP 403**, and R2 HEAD returned **404** before the matching upload. Chromium successfully uploaded the matching file under the existing CORS policy. A different payload of equal length sent to the existing key returned **HTTP 412** in Chromium; the stored original SHA-256 was unchanged.
- **Chromium:** temporary server limits of 12 KB and two photos exercised storage rejection, a mixed accepted/rejected batch, visible per-file feedback and manual recovery of a pending upload at the count cap. The existing row became READY without consuming a third slot. The READY total matched the actual originals plus WebP and thumbnail bytes. An intentionally over-limit event still published, required its password and delivered the original with a matching SHA-256.
- **Regression:** 288 offline checks passed, with two development-only tests skipped by that offline run. The focused quota suite passed both checks with development access enabled. All 22 existing private-media checks, TypeScript and scoped ESLint passed.
- **Cleanup:** the development server was stopped. Scoped database and R2 read-back verified removal of the browser's one account, one event, three photo rows, six storage objects and one gallery-specific password-attempt counter. No production resources were used, and nothing was deployed or pushed.

| Screenshot | What it shows |
| --- | --- |
| Usage at 390px | Committed, reserved and available bytes, plus a full photo quota |
| Batch results at 1440px | Storage and count rejections remain visible by filename; only the interrupted registered upload can be retried |

## Files and migration

- [Quota policy and accounting](../src/lib/upload-quota.ts), [registration and HEAD verification](../src/app/dashboard/events/[id]/actions.ts), [per-file feedback](../src/app/dashboard/events/[id]/upload-retry.ts).
- [Usage panel](../src/app/dashboard/events/[id]/UploadUsage.tsx), [dashboard](../src/app/dashboard/events/[id]/page.tsx), [batch uploader](../src/app/dashboard/events/[id]/BulkUploader.tsx), [admin event total](../src/app/admin/events/[id]/page.tsx) and [admin event list](../src/app/admin/events/page.tsx).
- [Deployment setting examples](../.env.example), [quota tests](../tests/event-upload-quota.test.js), [conditional PUT tests](../tests/upload-conditional-put.test.js) and [guarded development test runner](../tests/run-dev-integration.cjs).

**No migration:** the feature uses the existing required `Photo.fileSize` column, event relationships and parent-row locks. No existing rows, counters, certificate bytes, or historical migration files were changed by the implementation.

## Account-level exposure and next task

Development follow-up: [Task 4](photographer-pilot-access-v1.md) implements the retained-event cap and closed pilot admission. The account-control assessment below describes Task 3 before that follow-up.

Signup currently creates an **ACTIVE** photographer. Admins can suspend accounts and block individual events; the registration path rechecks those flags under lock. Those are reactive controls: they do not cap aggregate usage, delete retained media, or immediately revoke previously issued R2 URLs. An unrestricted active photographer can still create many events. Known participants and operator monitoring can constrain a tightly supervised walkthrough, but these controls are not an adequate spending ceiling for open signup or an unattended pilot.

Next, enforce a conservative **per-photographer cap on retained events** under the existing photographer lock, including expired and unpublished events with retained data, and use operator-approved onboarding. This bounds the number of event allowances a pilot account can draw on without introducing subscriptions. Establish verified offboarding and deletion before relying on that cap for sustained live intake.

The event quota is a budget for originals authorized through this version, not a hard ceiling on all billed R2 storage. Derivatives, existing objects or orphans not represented by registration metadata, and any pre-rollout URLs or older active writers are outside that guarantee. No automatic cleanup or account entitlement was added. Verify production CORS, signature behavior and retirement of older writers before a separate rollout.
