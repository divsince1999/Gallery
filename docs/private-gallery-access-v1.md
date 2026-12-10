# Commercial Readiness V1 Private Gallery Access

> Screenshot evidence is retained locally and excluded from the release commits.

**Task 2 · 8 December 2026 · Development only**

Photographers can now protect a gallery with a shared password without creating client accounts or replacing the client link. Existing galleries remain link-accessible unless their owner explicitly enables protection. This gives a photographer control over new access; it does not retract photos already downloaded or replace pilot consent and retention procedures.

## Photographer and client workflows

- Event creation defaults to **Password protected** and requires a password before saving in that mode. A photographer can reveal it or generate a random 24-character password. **Anyone with the link** is an explicit alternative.
- The owner can replace the password without seeing the stored one, leave a protected event’s password unchanged, or explicitly confirm disabling protection. Client links, WhatsApp and QR codes use the existing gallery URL and never include a password. Send the password separately.
- The signed-out client first sees the studio name and colours, a password field and retry guidance. The event title, client name, dates, photo list, filenames and downloads remain behind the password. After unlocking, refresh keeps access and **Lock gallery** clears access on that browser. No guest account is created.
- Draft, expired, blocked and suspended galleries remain unavailable. Protected and link-accessible photos still use the existing private R2 delivery. The photographer’s own dashboard and authorized admin inspection are unaffected by client passwords.

## Migration and changed files

| Change | Owning files |
| --- | --- |
| Add a nullable event password hash and revision with default zero; add indexed attempt counters | [Prisma schema](../prisma/schema.prisma), [migration SQL](../prisma/migrations/20261208000000_private_gallery_access/migration.sql) |
| Access setting, password generation and confirmation | [EventForm](../src/app/dashboard/events/EventForm.tsx), [create/edit actions](../src/app/dashboard/events/actions.ts), [edit page](../src/app/dashboard/events/[id]/edit/page.tsx) |
| Publish validation, revision changes and original-link sharing | [Publish action](../src/app/dashboard/events/[id]/actions.ts), [event detail](../src/app/dashboard/events/[id]/page.tsx), [sharing](../src/app/dashboard/events/[id]/PublishToggle.tsx), [admin block service](../src/lib/admin-service.ts) |
| Admission, signed sessions, trusted source and PostgreSQL limits | [Gallery access policy](../src/lib/gallery-access.ts), [gate projection](../src/lib/gallery-access-db.ts), [attempt counters](../src/lib/gallery-password-attempts.ts), [unlock and lock route](../src/app/api/gallery/[publicId]/access/route.ts) |
| Password screen and protected rendering | [Public page and metadata](../src/app/gallery/[publicId]/page.tsx), [password form](../src/app/gallery/[publicId]/GalleryPasswordForm.tsx), [client gallery](../src/app/gallery/[publicId]/ClientGallery.tsx) |
| Signed thumbnail, preview and original enforcement; cache isolation | [Derivative policy](../src/lib/derivatives.ts), [view route](../src/app/api/gallery/[publicId]/photos/[photoId]/view/route.ts), [download policy](../src/lib/downloads.ts), [download route](../src/app/api/gallery/[publicId]/photos/[photoId]/download/route.ts), [proxy](../src/proxy.ts), [Next configuration](../next.config.ts) |
| Byte-exact pinned CA on Windows | [Git attributes](../.gitattributes) |
| Regression and development test entry points | [Gallery access tests](../tests/gallery-access.test.js), [event action tests](../tests/commercial-event-actions.test.js), [guarded development test runner](../tests/run-dev-integration.cjs) |

`20261208000000_private_gallery_access` was the only pending migration applied to the authorized Seoul development database. The applied SQL checksum is `c2ca3862ec070c4cb614a2cbcc96e43a4209ce9d6513b0c5859597094ce80a71`. All **25** pre-existing event records remained in place with `NULL` password hash and revision `0`. No historical migration changed.

The Windows checkout had converted the pinned CA’s LF bytes to CRLF. The new attribute disables text conversion for that certificate only. Checkout filtering with `core.autocrlf=true` returns the unchanged tracked SHA-256 `700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7`. The certificate blob and strict TLS checks were not modified.

## Password and session security

- The server requires at least 10 characters, rejects invalid/control text and enforces bcrypt’s **72 UTF-8 byte** limit before hashing or comparing. Bcrypt cost is 12. A null hash represents link access; protected events cannot be saved without a valid new or existing password. No client page, response body, or sharing control receives a hash. Next development Server Function argument logging is disabled because event forms can contain passwords.
- The cookie is an HMAC-signed credential bound to the public gallery ID, access revision, expiry and a random nonce. It uses the existing server-side `NEXTAUTH_SECRET` with a gallery-specific signature namespace. It is HttpOnly and SameSite=Lax, with Secure and host-only `__Host-` naming in production. Lifetime is at most 24 hours, capped by event expiry. Local development over HTTP uses a non-Secure loopback cookie.
- All client routes apply the same publication, block, expiry, owner-status and gallery credential checks. Media also requires a READY photo belonging to the event. The public page checks the gate before requesting protected details, then rechecks the admitted revision in the detail query. Locked metadata is generic. HTML, React Server Component payloads, password responses and media redirects are not shared-cacheable.
- Password and protection changes, unpublication and administrative blocking advance the event revision. Editing the expiry of a protected event also advances it. Republishing or unblocking does not restore an earlier credential. **Lock gallery** clears this browser’s cookie; it does not invalidate a copy of that credential stolen before the lock.

## Password guessing protection

PostgreSQL atomically reserves up to **six password checks per gallery and source** and **30 across all galleries per source** in a 15-minute window. Successful comparisons count too. Throttled requests return HTTP 429 with `Retry-After: 900`; they never reach bcrypt. A gallery does not have a global lockout. Expired counters reset on the next qualifying request and are pruned in bounded batches during subsequent activity.

The direct Vercel path takes the platform-provided [`x-vercel-forwarded-for`](https://vercel.com/docs/headers/request-headers#x-vercel-forwarded-for), rejects missing or malformed values, and groups IPv6 addresses by /64. Counters use keyed digests rather than storing raw IP addresses. The only non-Vercel fallback is one bucket for localhost development. Verification fails closed if it cannot establish a trusted source or use PostgreSQL.

## Verification and screenshots

| Screen | Development capture |
| --- | --- |
| Creating a gallery at 360px | Default access mode and password generator |
| Editing a gallery at 1440px | Access settings with no existing password displayed |
| Client password screen | Mobile at 390px and desktop at 1440px |

- **TypeScript and scoped ESLint:** passed.
- **Offline regression:** 286 passed; the one database-only test was skipped locally and passed under the guarded runner. It verified six admissions under nine concurrent attempts, an independent allowance from a different source, expiry reset, and the cross-gallery source cap.
- **Development integration:** 22 private-media checks and 19 admin checks passed. The tests cover the shared preview/original policy, cross-event photo denial, revision invalidation, owner and admin inspection, administrative blocking, and audit-log integrity.
- **Playwright Chromium:** verified the photographer’s default, required password, secure generation and visibility, blank edit field, and confirmation before switching off protection. The link stayed unchanged through password and mode changes, and clipboard, WhatsApp intent and QR code contained no password.
- **Client end to end:** mobile and desktop unlocked without an account; the gallery fit at 360, 390, 768 and 1440px. Anonymous HTML, RSC/prefetch responses and direct media contained no protected data; media routes denied access until authorized. Browser checks also covered bad passwords, HTTP 429, foreign-origin submission, tampered and cross-gallery credentials, refresh, Lock gallery, rotation, unpublish/republish, block/unblock, and expiry. The downloaded original matched the synthetic upload by SHA-256. A legacy link-accessible fixture opened without a password.
- **Browser history:** simulated persisted-page events hid the protected document and forced a fresh admission request after clearing the cookie. Native back/forward caches were not separately certified on Safari or Firefox.
- **Cleanup:** the local server was stopped. Scoped database and R2 read-back confirmed removal of four disposable accounts, five events, one photo row, three storage objects, four per-gallery attempt counters and two fixture audit rows. The shared localhost source counter follows normal expiry. Production resources, deployment configuration and GitHub were untouched; no deployment or push was made.

## Remaining limits and next task

- Passwords are shared, not per-recipient identities. A recipient can forward the password; changing it revokes new access for all clients, not just one. An already-open page may still show photos that were delivered before revocation. Downloads cannot be recalled. Already-issued R2 signed URLs may work for up to **60 seconds for derivatives** or **5 minutes for originals** from issuance.
- Visitors sharing a public address also share the rate budget. Limits slow guessing but do not stop a widely distributed attacker; generated passwords are recommended. A reverse proxy or hosting change requires re-verification of trusted source handling. Vercel production routing and CDN behavior were not tested or changed in this task.
- Before a future production rollout, verify the trusted forwarding header and retire or isolate all older deployments and aliases that can read the same production gallery data. Older code does not enforce the password column. Rollback to an unprotected reader is not safe once owners start enabling passwords.
- Next: enforce **event upload budgets** on the backend, including in-flight originals and failure cleanup, then establish verified operator deletion and offboarding before live client intake.
