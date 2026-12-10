# Commercial Readiness V1 Event Deletion

> Screenshot evidence is retained locally and excluded from the release commits.

**Task 5 · 9 December 2026 · Development only**

**Task 5.1 follow-up:** [Storage write fencing](event-storage-fencing-v1.md) lets newly created galleries under the F1 writer protocol complete deletion and release their slot. Empty write-blocking markers remain. The physical-empty cleanup and legacy settlement limitations below still apply to non-F1 galleries.

Photographers can request permanent deletion of an owned event and reclaim its slot **when Gallery can establish that no application storage write can still commit**. The existing direct-PUT and processing protocols do not provide that proof for events with writer history. Such events are hidden immediately but remain **deletion pending** with their quota slot occupied. There is no timed or administrative override that marks them deleted solely because a URL or lease expired.

## Photographer workflow

Open an event and select **Delete event permanently**. The confirmation shows the event name, registered photo count and READY storage, distinguishes deletion from unpublishing and requires typing `DELETE`. While a request runs, its controls prevent another submission. A pending event stays in the dashboard with a retry button and details visible to its owner; normal edit, upload, publication and preview controls are removed. An administratively blocked event cannot be newly deleted by its owner. Other events remain available.

## Durable transition and writer settlement

The owner action locks **Photographer → Event**, verifies current active ownership, writes `deletionRequestedAt`, switches the event to `DRAFT`, turns on the existing event write/access barrier, and increments the gallery access revision. The transition and `EVENT_DELETION_REQUESTED` audit entry commit together. A database check keeps pending events blocked and draft even if an older event update is attempted. Administrative unblocking is refused. The owner and admin derivative routes independently deny pending events, which is distinct from normal administrative blocks.

The supported cloud writers are the direct original-upload action and the processing worker. The upload action holds the parent locks through original-key registration and issues a **900-second**, size-bound, create-only R2 PUT. Upload verification reads a private R2 HEAD before admitting the original to processing. The worker claims a photo under the same parent order, renews a five-minute attempt lease to admit its derivative-write stage, writes attempt-specific WebP objects and conditionally finalizes counters. Its attempt cleanup only deletes keys for that attempt. Deletion closes the existing blocking gate for new signatures, verification, claims, lease renewal and finalization. A worker or PUT admitted before that transition may still have an outstanding storage operation.

An expired URL, expired lease, canceled client, or empty listing is not proof of settlement. R2 evaluates create-only conditions at commit time, and a negative read can precede a late PUT. See [R2 conditional writes](https://developers.cloudflare.com/r2/api/s3/conditional-operations/#atomicity) and [R2 consistency and in-flight writes](https://developers.cloudflare.com/r2/reference/consistency/#negative-reads-and-in-flight-writes). Gallery therefore keeps any event with an allocated original key, derivative metadata, a non-pending photo state, a processing attempt, or a lease on hold. It does not delete its objects or release its slot. This includes ordinary uploaded galleries, even READY ones. Automation completes for events without a recorded application writer, such as unused events, assuming the supported application paths are the only writers. External tools and older deployments that bypass these locks must not write to the same event namespaces.

## Object scope, verification and quota release

When admitted, a cleanup request checks the exact `events/<event-UUID>/` prefix in each configured R2 bucket. It only accepts UUID original keys, UUID-based WebP and thumbnail keys, and their supported attempt suffixes. Legacy unsuffixed derivatives are included. Unrecognized objects stop cleanup rather than expanding scope. Shared branding lives outside that prefix and is not touched.

Each retry drains at most 100 keys per bucket from the front of the prefix, checks per-object errors, then lists both prefixes again. Restarting at the first page after deleting avoids skipping keys on a changing list. The storage work has a bounded deadline and does not hold a database transaction. Only successfully completed, empty verification listings permit finalization. A failed listing, partially successful delete, unknown key, remaining page, or database write failure leaves the event pending.

Finalization reacquires the parent locks, rechecks ownership and writer evidence, deletes the event's `Photo` rows, removes the `Event`, and records `EVENT_DELETED` with the removed row count and verified-absence result. The event and evidence commit atomically; a failure rolls back all database changes, and storage verification can safely run again. The existing retained-event count releases exactly one slot when the event row disappears. READY-only counters disappear with the event, not while cleanup is pending; unrelated event counters, photographer data, branding and audit history are untouched. Privacy rate-limit counters have no event foreign key and expire under their existing policy.

## Migration and source references

The additive [event deletion migration](../prisma/migrations/20261209000000_event_deletion/migration.sql) adds one nullable timestamp and the write-barrier check. It was applied only to the verified Seoul development database, preserving all 25 existing events and earlier migration records. Applied SQL SHA-256: `aecba7bb1d3ebc13e5451b3b5622aecc1995f75c6a9641c41c71ada8c441dfdf`.

- [Owner deletion action](../src/app/dashboard/events/[id]/deletion-action.ts), [confirmation and retry UI](../src/app/dashboard/events/[id]/EventDeletion.tsx), [event view](../src/app/dashboard/events/[id]/page.tsx), [dashboard](../src/app/dashboard/page.tsx).
- [Deletion transaction and evidence](../src/lib/event-deletion.ts), [R2 cleanup and verification](../src/lib/event-cleanup-storage.ts), [derivative authorization](../src/lib/derivatives.ts), [administrative restrictions](../src/lib/admin-service.ts), [focused tests](../tests/event-deletion.test.js).

## Verification and screenshots

- **Focused and database tests:** all three checks passed, including cross-account denial, typed confirmation, duplicate admission, refusal of expired/stale workers, refusal of upload signing and verification after restriction, retained quota, exactly-once release under concurrent cleanup, and rollback of photo/event removal after an injected finalization failure. Storage fixtures covered bounded batches, exact scope, per-object failure and a failed or unconfirmed verification listing.
- **Chromium on development resources:** a password-unlocked gallery and its download route returned 404 immediately after the deletion request. A real PUT authorized before that request returned HTTP 200 when released afterward. The photo remained pending, verification was denied and the event still occupied its slot. Retry did not treat the write or any empty listing as settled.
- **Real R2 cleanup:** a separate synthetic event had one original, two WebP variants and an attempt-specific orphan seeded by acknowledged SDK requests, with no application write capabilities issued. Gallery deleted them and released one slot. Independent HEAD requests returned 404 for each removed object. The neighboring event's original and derivatives and the shared studio logo had unchanged SHA-256 values. The neighboring gallery still required its password and delivered the original with a matching SHA-256.
- **Regression:** 293 offline checks passed; four development-only checks were not run by that offline command. The deletion integration and all 22 existing private-media checks, TypeScript and scoped ESLint passed.
- **Cleanup:** the local server stopped after browser verification. Scoped fixture cleanup removed the remaining test account, brand, two events, three photo rows, three test audit entries, two gallery-specific counters and eight storage objects. Read-back verified all 12 recorded fixture keys absent, including the four removed by the application workflow. The separate database suite also verified removal of its temporary rows.

| Screenshot | Evidence |
| --- | --- |
| Confirmation at 390px | Event details and exact typed confirmation |
| Pending at 390px | Gallery closed, slot retained, retry available |
| Completion at 1440px | Verified slot release; pending and neighboring events still listed |

## Retention and next step

| State | Access and storage |
| --- | --- |
| Expired | Public app access is denied; storage and the event slot are retained. No automatic expiry deletion. |
| Unpublished | Public app access is denied but the owner can republish; storage and the slot are retained. |
| Deletion pending | Live app access and new writes are denied; the slot stays occupied until verified cleanup. This cannot be undone through ordinary event controls. |
| Permanently deleted | Recognized R2 objects are absent and the event/photo rows are removed; the slot is released. Audit evidence remains. |

Previously issued signed GET URLs are not revoked by a database transition and may work until expiration or underlying object removal. Previously downloaded copies cannot be recalled. This procedure does not immediately erase historical database backups; hosted backup retention depends on operator/provider policy and was not verified here. No production resources or deployment configuration were changed, and nothing was deployed or pushed.

**Next: make admitted storage writes settleable.** Prototype a storage-side, single-settlement upload authorization (for example, a server-controlled multipart completion with abort and verification) and durable settlement evidence for derivative writes. Prove that requests already in flight cannot create objects after final cleanup, and define a safe path for legacy authorizations. Until then, deletion of previously uploaded galleries remains pending rather than reporting unverified erasure.
