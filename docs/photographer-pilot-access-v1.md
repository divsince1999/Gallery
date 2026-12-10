# Commercial Readiness V1 Photographer Pilot Access

> Screenshot evidence is retained locally and excluded from the release commits.

**Task 4 · 9 December 2026 · Development only**

The pilot defaults to **three retained events per photographer**, and public photographer registration is closed unless an operator explicitly enables it. Existing accounts retain their current roles and statuses; no existing gallery is removed, unpublished or disabled for being over the cap.

## Account quota and enforcement

The server-only `GALLERY_PHOTOGRAPHER_MAX_RETAINED_EVENTS` setting accepts a positive integer and defaults to `3` when unset. An invalid value denies new event creation with a readable error and leaves existing events accessible. The cap applies to every active account that can create events, including administrators using their photographer dashboard.

The only supported event-creation path authenticates the photographer, locks their row with `FOR UPDATE`, rechecks active status and counts **all** of their `Event` records. The count and insert occur in the same `READ COMMITTED` transaction, under the same lock. Draft, published, unpublished, expired and administratively blocked events all retain their slot. Client-submitted fields cannot choose a different owner. No quota ledger or database migration was added; the existing event ownership index supports the count.

Per-event defaults remain **10,000,000,000 original bytes**, **3,000 registered photos** and **50 MiB per individual file**. Account limits do not change event-level reservation, upload recovery, gallery access or delivery. An existing above-cap account cannot create an event but can continue to use the events it already owns, subject to the usual event and account restrictions.

## Dashboard and admin visibility

The photographer dashboard reports retained events, maximum events and remaining slots. At the cap it explains that unpublishing and expiry do not free a slot. The new-event page shows the same guidance when creation is unavailable, and a stale form receives the server-side rejection. Existing event links remain visible. The admin directory and photographer detail show retained-event counts against the same cap; READY originals and derivatives remain separately labelled storage totals, not reservations. The admin shell stacks its navigation above the content on mobile.

## Controlled admission and operator workflow

1. Leave `GALLERY_PHOTOGRAPHER_REGISTRATION` unset or set it to `closed`. Only exact `open` enables public signup. Signup is rejected inside the server action, not merely hidden on the home page. Existing photographer login and public client-gallery routes do not depend on this setting.
2. Verify the prospective photographer’s identity and email through the operator’s existing trusted channel. Sign in as an active administrator and open **Admin Portal → Photographers → Admit photographer**.
3. Enter the verified email, name and a unique initial password of 12 or more characters (at most 72 UTF-8 bytes). The app stores only its bcrypt hash and creates an active `PHOTOGRAPHER`, never an administrator. Share the sign-in address and the password securely. The app does not send mail, show the password again, or require a reset on first sign-in.
4. Confirm the active account and admission audit entry. Admission refuses an existing address without changing its password, role or suspension state. Use the existing deliberate reactivation action for a verified previously suspended account if appropriate.

Task 6.1 adds a [first-login password change and administrator-assisted recovery workflow](photographer-account-recovery-v1.md) in development. Supervise the initial change after secure handoff; use recovery rather than duplicate admission when credentials are lost.

The admission page and mutation both require the existing admin authorization guard. Inside the write transaction, the mutation also locks the administrator’s account and rechecks the current `ADMIN` role and `ACTIVE` status. The account and its `PHOTOGRAPHER_PROVISIONED` audit row commit together; the audit contains no password or hash. No new approval state, invitation service, email verification or permissions system was introduced. For isolated development tests that specifically need self-service, start the development server with `GALLERY_PHOTOGRAPHER_REGISTRATION=open` and restore closed mode for pilot checks.

## Implementation references

- [Pilot policy](../src/lib/photographer-pilot.ts), [server event creation](../src/app/dashboard/events/actions.ts), [dashboard](../src/app/dashboard/page.tsx), [usage panel](../src/app/dashboard/RetainedEventUsage.tsx), [new event page](../src/app/dashboard/events/new/page.tsx), [server setting examples](../.env.example).
- [Public signup action](<../src/app/(auth)/actions.ts>), [signup page](<../src/app/(auth)/signup/page.tsx>), [pilot admission page](../src/app/admin/photographers/new/page.tsx), [admission action](../src/app/admin/photographers/new/actions.ts), [directory](../src/app/admin/photographers/page.tsx), [photographer detail](../src/app/admin/photographers/[id]/page.tsx), [admin layout](../src/app/admin/layout.tsx).
- [Focused tests](../tests/photographer-pilot.test.js) and [guarded development runner](../tests/run-dev-integration.cjs).

## Verification and screenshots

- **Real development PostgreSQL:** two independent Prisma clients competed for the final event slot. The same creation action the app uses admitted exactly one request. It also passed below-cap, exact-cap, above-cap, independent-account and retained-state cases. The suite checked cross-account denial, suspension, closed-signup denial, rejection of a non-admin or newly suspended administrator, correct role/status and credential hashing, and atomic admission auditing. All four focused checks passed.
- **Chromium, 390px and 1440px:** public signup was closed. The admin admission UI worked at 390px and correctly denied signed-out and non-admin visitors. An existing photographer signed in as before; a newly admitted photographer signed in at 1440px and created their own independent event. A stale form received the server quota error. The owner dashboard and admin detail showed the usage, including an existing fixture at four of three slots.
- **Existing flow:** the over-cap photographer could still upload and process a synthetic original and publish a protected event. The client saw the password screen, was denied a direct download before unlocking, and then downloaded the original with a matching SHA-256.
- **Regression:** 291 offline checks passed. Three development-only tests were skipped by the offline runner; the pilot and upload quota tests ran separately on guarded PostgreSQL. Both upload-quota checks, all 22 private-media checks, TypeScript and scoped ESLint passed.
- **Cleanup:** the local server was stopped. Scoped database and R2 read-back confirmed removal of three disposable photographer accounts (including the test administrator), five events, one photo row, three storage objects, one admission audit entry and one gallery-specific password counter. The shared localhost attempt window expires normally. No production resources were used.

| Screenshot | What it shows |
| --- | --- |
| Closed registration, 390px | Existing-account login remains available |
| Administrator admission, 390px | Mobile admin form for a verified photographer |
| Owner dashboard, 390px and 1440px | At-cap and over-cap usage alongside existing event links |
| Stale-form rejection, 390px | Server rejection at the event cap |
| Administrator usage, 1440px | Retained-event quota separated from READY storage |

## Remaining exposure and next task

- Three in-budget events at the default settings can authorize up to **30 GB of registered original bytes and 9,000 photo registrations** per photographer. This is not a cap on billed R2 storage. Derivatives count separately, and previously stored objects, older signed authorizations and orphaned files may not match current registration rows.
- Failed and abandoned registrations continue to consume event quota; there is no automatic reclaim. Expired, unpublished and blocked galleries still retain their files. Existing over-limit accounts and events remain above the nominal ceiling until the operator can remove retained data safely.
- Public signup must remain closed during the pilot. Turning it on permits multiple accounts, each with its own allowance. Closed mode cannot prevent an operator from admitting a duplicate identity, so review existing accounts and verify each new participant. The application does not verify email possession automatically; [account recovery](photographer-account-recovery-v1.md) requires an administrator to verify identity independently.
- Production still runs the previous release. Before a separate rollout, ensure no older public signup or event-creation deployment can write to the same production database. This task did not deploy, push or change production configuration or resources.

**Next: verified event deletion and storage cleanup.** Provide an operator-controlled delete workflow that makes the event unavailable, handles outstanding writers and R2 objects, verifies cleanup, and releases the retained-event slot only after the retained event is actually removed.
