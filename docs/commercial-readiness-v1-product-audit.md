# Commercial Readiness V1 Product Experience Audit

> Screenshot evidence is retained locally and excluded from the release commits.

**8 December 2026 · Development only · Starting commit `a46e15c142ad75a52e9d50d24c46c0e8e5f0673e`**

Gallery is ready for an operator-led walkthrough with synthetic or explicitly approved, non-sensitive photographs. It is **not ready for unattended self-service or sensitive client galleries**. The changes make the first delivery easier to complete and explain exactly what publishing and expiry do. They do not turn an unlisted gallery link into an access control.

## Customer journeys inspected

| Journey | What was inspected |
| --- | --- |
| Discover and sign in | Homepage to photographer signup; registration confirmation; rejected credentials and successful login; first empty dashboard and its next actions. |
| Prepare an event | Save the studio name and colours; see which details clients receive; create a draft, edit event details, and check expiry. |
| Upload and process | Bulk selection, unsupported file feedback, original transfer and progress, separate processing state, and original upload retry. The owner preview shows only ready photos. |
| Publish and share | Publish when a photo is ready; copy the client link, inspect the WhatsApp message without sending it, and decode the generated QR. Unpublish without replacing the link; check the client's experience after expiry. |
| Receive and browse | Open as a signed-out client; confirm branding and thumbnails; open the full-screen viewer; move between photos; download an individual original; check preview loading, unavailable and expired states. |

## Findings by priority

| Priority | Finding and evidence | Outcome |
| --- | --- | --- |
| P0 | **Sensitive galleries have no recipient authentication.** A signed-out visitor with the published link can view previews and obtain originals. The page and media routes enforce event state, not recipient identity. The former metadata even described this as a private gallery. | Clarified link access and consent in the product; added `noindex` as a discoverability hint, not a security control. Sensitive client photos remain out of pilot scope until access control and consent are addressed. |
| P1 | **The mobile photographer dashboard was clipped.** At 360px the fixed 256px navigation left only 104px before dashboard padding; the first-use content and actions were off-screen. | Put navigation above content on small screens; kept the sidebar on desktop. Made the first-event and branding actions visible. |
| P1 | **There was no product entry point, and slow submissions looked idle.** The root redirected to the protected dashboard and then to login for a visitor. Signup, login, event creation and branding saves did not indicate pending submission. A browser test also reproduced being sent back to login after successful sign-in when the dashboard had already redirected the visitor. | Added a product homepage and next steps, submission feedback and error announcements, and a clear Brand Kit saved state. Successful sign-in makes a fresh dashboard request with the new session. |
| P1 | **A photographer could publish an empty or already expired gallery and had no edit route.** The baseline accepted publication with no ready photos and did not check expiry in the publish action. A client could receive a link with nothing to view or an unexplained 404. | Publication now requires one ready photo and a non-expired event on the server. Owners can correct details and expiry without replacing the link. Expiry is shown in IST and explained as an access cutoff, not deletion. |
| P1 | **Client viewing lacked keyboard and recovery cues.** A clickable thumbnail wrapper had no keyboard semantics. The viewer did not tell a client if a preview was still loading or failed, and the generic 404 gave no next action. | Added focusable photo controls, a labelled viewer, larger touch controls, preview loading/retry, and an unavailable page that tells the client to contact their photographer without disclosing event or account state. |
| P1 | **Ready and uploaded mean different things, but the handoff was easy to miss.** Upload progress describes original transfers; the client grid exposes only processed photos. React also logged duplicate sibling keys on the event detail page. | Linked the uploader directly to photo processing and kept the explicit distinction. Gave the uploader and processing panel distinct keys so they keep their own identity across refreshes. |
| P2 | **Studio branding is limited to name and colours in the owner workflow.** The viewer can display an existing logo URL, but Brand Kit offers no logo upload. The public grid also has no page boundaries or filters. | Kept the branding model and gallery architecture. Defer logo management and test realistic gallery sizes before raising the pilot cap. |

No core-delivery P0 was reproduced in the development workflow with properly configured storage. The P0 above is a privacy gate for using sensitive photographs, not an authorization bypass of the current bearer-link design.

## Implementation and source references

| Change | Main files |
| --- | --- |
| Public product entry point and account feedback | [Homepage](../src/app/page.tsx#L10), [site metadata](../src/app/layout.tsx#L15), [signup](<../src/app/(auth)/signup/page.tsx#L7>), [login](<../src/app/(auth)/login/page.tsx#L10>) |
| Responsive navigation, first event and branding | [Dashboard layout](../src/app/dashboard/layout.tsx#L9), [dashboard empty state](../src/app/dashboard/page.tsx#L42), [brand settings](../src/app/dashboard/brand-kit/page.tsx#L31), [pending save button](../src/app/dashboard/SaveButton.tsx#L5) |
| Create and edit details; preserve access checks and the existing gallery identifier | [Create page](../src/app/dashboard/events/new/page.tsx#L6), [edit page](../src/app/dashboard/events/[id]/edit/page.tsx#L8), [shared event form](../src/app/dashboard/events/EventForm.tsx#L8), [event actions](../src/app/dashboard/events/actions.ts#L40), [date formatting](../src/lib/gallery-dates.ts#L1) |
| Owner visibility, link access, upload and expiry feedback | [Event detail](../src/app/dashboard/events/[id]/page.tsx#L15), [guarded publish action](../src/app/dashboard/events/[id]/actions.ts#L343), [sharing panel](../src/app/dashboard/events/[id]/PublishToggle.tsx#L52), [uploader](../src/app/dashboard/events/[id]/BulkUploader.tsx#L243) |
| Client gallery and access-denied experience | [Public page and metadata](../src/app/gallery/[publicId]/page.tsx#L11), [preview state and controls](../src/app/gallery/[publicId]/ClientGallery.tsx#L52), [unavailable page](../src/app/gallery/[publicId]/not-found.tsx#L1) |
| Regression coverage and milestone status | [Event action tests](../tests/commercial-event-actions.test.js#L64), [current state](../current-state.md) |

Upload signing and retries, processing leases and recovery, owner and admin restrictions, signed media routes, and production TLS code were not replaced. Public media payloads expose only the information the gallery UI uses, not the underlying derivative keys.

## Browser evidence and test results

| Screen | Before | After |
| --- | --- | --- |
| Photographer dashboard, 360px | Sidebar clips the content | Responsive navigation and first-event actions |
| Unavailable client gallery, 390px | Generic 404 | Actionable gallery message |
| Branded gallery and photo viewer | — | Gallery at 390px and 1440px, viewer at 390px |

- **Playwright Chromium:** The photographer dashboard and signed-out client gallery had no horizontal overflow at **360, 390, 768 and 1440px**. The public grid had **2, 2, 4 and 5 columns**, respectively. The event detail page also fit at 360px.
- **Onboarding:** The homepage login action takes guests to login and signed-in photographers to their dashboard. Account creation and sign-in show pending feedback, and a fresh photographer can open the event form from the empty state.
- **Delivery:** A multi-file selection accepted two JPEGs and rejected a text file. A third JPEG's development storage PUT was interrupted three times; the retry cycle exhausted, manual Retry uploaded it, and all three became READY. Publication, clipboard copy, QR decoding and WhatsApp message generation used the same client URL. No WhatsApp message was sent.
- **Client:** A separate browser context with no session loaded the studio branding and the thumbnails. Keyboard open, arrow navigation, Escape and focus restoration worked. A delayed preview showed a loading state; a failed preview recovered on retry. An original downloaded from the lightbox matched the synthetic source by SHA-256. Unpublished and expired galleries, their thumbnails and original-download routes returned HTTP 404; editing the event and republishing kept the link unchanged.
- **Automated checks:** 278 existing offline checks passed, covering processing, uploads and the TLS release guard. Three new event-action regressions passed. The guarded development private-media suite passed 21 tests, including block, suspension, expiry, tenant containment and admin inspection. TypeScript and scoped ESLint passed.
- **Cleanup:** The local server was stopped. Scoped cleanup and read-back verified removal of 7 disposable photographers, 5 events, 10 photo rows and 24 development storage objects from the audit runs.

## Commercial gaps and pilot disposition

| Capability | Actual implementation and enforcement | Pilot disposition |
| --- | --- | --- |
| Event storage limit, photo count and aggregate consumption | No event, account or platform upload quota was found in the registration path. Per-browser concurrency (four) and duplicate detection are not caps on total uploads. | **Block unattended onboarding.** Set a small operating envelope for a supervised synthetic cohort; before open or paid intake, enforce reservation and release of count/bytes on the backend. |
| Maximum file size | [Backend registration](../src/app/dashboard/events/[id]/actions.ts#L55) accepts JPEG, PNG or WebP metadata up to **50 MiB** and verifies stored size and type before advancing the photo. This is more than frontend validation, but the [direct storage authorization](../src/app/dashboard/events/[id]/actions.ts#L217) does not bind byte length; mismatched or abandoned originals need storage-side controls and cleanup. | Adequate as a supported-file limit for a supervised, trusted small cohort. Not adequate as the only spending or abuse guard. |
| Gallery expiry | Nullable timestamp. The [page](../src/app/gallery/[publicId]/page.tsx#L93), [derivative authorization](../src/lib/derivatives.ts#L84) and [original authorization](../src/lib/downloads.ts#L21) enforce expiry, active owner, and publication state. New date-only entries cut off at **05:30 IST** on the selected date; older timestamps are not rewritten on unrelated edits. | Works for a controlled pilot if the cutoff is agreed and set. Already-issued storage URLs have short lifetimes and are not actively purged; downloaded copies are outside Gallery's control. |
| Retention and permanent deletion | No product workflow for durable photo or event deletion and no expiry-triggered purge found. Worker cleanup of rejected derivatives is not a retention system. Bucket-level retention configuration was not changed or inferred from source. | **Block live client intake** until the operator can promise and actually perform scoped deletion across the database and both object families, with verification. |
| Photographer account deletion | No self-serve or operator account deletion flow. Suspension disables access; it does not delete photos or records. | Self-service can wait for a small cohort if a verified operator offboarding and data-deletion process exists first. |
| Gallery passwords / recipient access | No password, recipient identity, or recipient-level revocation. Anyone holding the gallery link can view and download; signed storage delivery is distinct from gallery authentication. | **Block sensitive client photos.** Use synthetic or expressly approved non-sensitive material with clear sharing consent and expectations in any early walkthrough. |
| Password recovery | Credentials signup and sign-in exist; no reset or recovery route was found. | Can defer self-service in a closely supported walkthrough. Define a verified operator support escalation before relying on Gallery for client deadlines. |
| Event-level usage tracking | [Backend counters](../src/lib/event-counters.ts#L28) reconcile READY photo count and original + preview + thumbnail bytes. They are not reservations or a complete billable storage inventory; pending and failed originals may be omitted. No view/download analytics were found. | READY counters suffice for a small trial, not quota enforcement, full cost reporting or billing. Analytics can wait. |
| Manual photographer onboarding | Open credentials signup creates an active photographer. No invite, approval, or dedicated provisioning workflow for photographers was found; admin provisioning serves a different role. | Assisted signup with known operators is enough for a supervised walkthrough. A restricted cohort needs enforceable admission control before broader exposure. |
| Payment readiness | No checkout, subscriptions, billing lifecycle, or entitlements in the application. Product-scope pricing is not implemented billing. | Defer for a no-charge pilot. |
| Privacy policy and terms of service | No in-app policy or terms pages or onboarding acceptance flow were found. Share copy now explains access, not data handling or contractual terms. | Before collecting or hosting real client material, establish clear notice, consent, retention, support and deletion commitments. |
| Large-gallery usability | The [public gallery](../src/app/gallery/[publicId]/page.tsx#L81) queries and renders the entire READY list with lazy thumbnails; there is no public pagination. The owner limits initial preview tiles and paginates processing rows, but still fetches the full list. | Defer redesign for small, capped galleries. Measure a representative wedding gallery on mobile before promising large-event delivery. |

## Recommended next implementation task

**Private gallery admission for a controlled pilot.** Decide which recipients need access and how it is revoked. Then add a minimal per-gallery access mechanism, such as a separately delivered passcode with attempt limits, a short access session, and the same access decision for the gallery page, thumbnails, web previews and original download signing. Verify that unpublishing, blocking and expiry prevent new access even with a previously valid session. Follow with backend upload limits and an operator deletion and offboarding procedure before inviting live client work. Keep payments and large-gallery redesign out of that slice.

## Risks and verification limits

- Browser checks used synthetic images in Chromium at the requested widths, not native mobile browsers or assistive technology. They verify a small gallery, not realistic wedding volume, unreliable mobile networks, or production latency. Initial page load remains server-rendered; the tested loading/retry UI is for the full-screen photo preview.
- The development originals bucket accepts conditional browser uploads from `http://localhost:3000`. The earlier test port was not allowed by CORS; testing moved to the allowed origin without changing settings. Browser transfer failures were deliberately simulated, not observed defects in the production service.
- The Windows checkout converted the pinned CA from the repository's LF bytes to CRLF, so the strict TLS checks initially refused it. The suite passed using the exact tracked certificate bytes. The local byte substitution was temporary; neither the tracked CA nor the production TLS guard was changed. Use byte-exact files for release verification.
- Production configuration, database, R2, Vercel, and GitHub were not modified. No deployment, migration, or push was performed.
