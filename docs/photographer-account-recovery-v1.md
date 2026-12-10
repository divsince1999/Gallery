# Commercial Readiness V1 Photographer Account Security and Recovery

> Screenshot evidence is retained locally and excluded from the release commits.

**Task 6.1 · 10 December 2026 · Development only**

Gallery now supports a photographer changing their own password and an active administrator issuing a single-use recovery code after independently verifying a photographer. Both workflows revoke older account sessions. Public registration remains closed by default; no public recovery request, automated message or administrator-account recovery has been added.

## Photographer password change

Open **Profile → Change account password**, enter the current password, and enter and confirm a new one. Accessible visibility buttons reveal only the selected field. The live active account, not a submitted ID, is the target. The new password must have at least 12 characters after trimming for the length check, fit within bcrypt’s 72 UTF-8 byte limit, and differ from the current password. The stored value retains the submitted characters; Gallery does not trim it before hashing. Invalid Unicode and control characters are refused. The current credential must also fit safely within bcrypt’s byte limit; use administrator-assisted recovery for legacy credentials that cannot be entered within that limit.

After checking the current hash, the server conditionally replaces it with a bcrypt cost-12 hash, advances the account revision and clears any outstanding recovery code. The update matches the active account, role, prior hash and revision, so a concurrent credential change cannot be overwritten by a stale submission. The browser attempts local sign-out and returns to a fresh login. Server-side revocation applies even if the client cannot clear its cookie.

## Administrator-assisted recovery and handoff

1. Verify ownership through a previously established trusted private channel. Do not assume that a newly supplied address, unverified inbox or WhatsApp account proves ownership. Never ask for the existing password. For suspected compromise, use the existing suspension control before issuing recovery to prevent fresh logins with the old password.
2. As an active administrator, open the photographer record and select **Photographer account recovery**. Confirm that verification occurred and select a non-sensitive reason from the fixed list. The server checks the live administrator role, status and session revision inside the administrative lock and allows only a `PHOTOGRAPHER` target. The feature cannot reset an administrator.
3. Copy the code from its one-time display. Share the `/recover` page address and the raw code separately through the verified private channel; the photographer pastes the code into the form. Do not append it to a URL, issue ticket, audit note or public message. Clear the displayed code and clipboard after handoff. A lost or uncertain handoff requires issuing a replacement, which invalidates the previous code.
4. The photographer sets and confirms their own new password, then signs in again. Recovery does **not** reactivate a suspended account. An administrator can use the existing explicit reactivation workflow after reviewing the compromise. Issuing a code revokes existing sessions immediately, but the old password is not replaced until redemption; suspension is the containment step when that password may be compromised.

For **initial admission**, confirm the identity and email, issue a unique initial password meeting the same policy, and hand it over privately. At first sign-in, guide the photographer to Profile to change it and sign in again. This is a supervised recommendation, not a forced wizard or invitation platform.

## Credential and session architecture

- A recovery code contains 256 bits from `randomBytes`. A SHA-256 digest is indexed on the account; the raw code is never stored. A replacement atomically overwrites the digest and expiry and increments the session revision. Expiry is at most **30 minutes** from issuance, evaluated by the database clock. Only a valid, unexpired photographer credential reaches expensive password hashing. Redemption conditionally updates the row, consumes the digest and expiry, increments the revision, and records a completion audit entry in one transaction. Competing submissions cannot both consume a code.
- Issuance and redemption use the existing append-only audit log, with fixed reasons and no passwords, raw codes or digests in the entries. The raw code appears only in the initiating administrator’s action response and temporary screen state. The public recovery form submits it in a POST, not in a query string. The page is uncached, has `Referrer-Policy: no-referrer` and restricts resource loads to its own origin. It has no third-party resources and no API that issues a code by email.
- Credentials sign-in captures the database `sessionRevision` in the NextAuth JWT. A session refresh does not upgrade that revision. Actual dashboard, administrator and API authorization compares the signed revision with the live account, while keeping the active-status and role checks. Sessions from before the revision rollout have no claim and are denied until sign-in. The inexpensive proxy is only a navigation filter, not the source of authorization.
- Upload verification carries the signed claim into its existing scoped PostgreSQL query; upload registration and verification recheck it under the photographer row lock. No extra account database query was added to those authorization paths. Operations already admitted before revocation can still finish where a downstream service has been granted access. Already issued R2 URLs **are not revoked immediately** and may remain usable until expiry. A stale browser view is not an authorization grant; restoring a protected page from browser history triggers fresh validation.
- Client gallery unlock sessions check their own event revision and password, not the photographer account revision. Password change and recovery do not alter gallery passwords, published event state or gallery unlocks. Existing suspension, publication and expiry restrictions still apply. Suspension alone is not a promise of permanent JWT revocation after reactivation; credential change/recovery advances the revision.

## Migration and release checklist update

The [additive account recovery migration](../prisma/migrations/20261210000000_photographer_account_recovery/migration.sql) adds a non-null integer session revision defaulting to zero, a nullable recovery digest with a unique index, and a nullable recovery expiry. It was applied only to verified Seoul development PostgreSQL. All 12 existing accounts, their passwords and associated existing events and audit data matched the pre-migration snapshot. Applied SQL SHA-256: `289348a8315f48459d70ce581247cfdc3bd617258e0b2838a91359feb3ad371e`.

Use the [consolidated release checklist](photographer-experience-v1.md#consolidated-production-release-checklist--planning-only) and add these release gates:

1. Include the account-recovery migration **after** private gallery access, deletion lifecycle and F1 fencing in the verified pending migration plan. Apply the schema before serving code that reads the new fields. Preserve the previous checksums, credentials and strict database TLS. No production migration was performed in this task.
2. Retire or isolate older deployments that can still read, sign or mutate without account revision checks. A mixed or rollback deployment that ignores the revision could accept revoked JWTs. Prepare a recovery artifact enforcing the **same account revision and gallery/storage protections**; fail closed rather than serving an older bypass. Expect one photographer/admin re-login after the upgrade for old JWTs without a revision.
3. Verify the real canonical sign-in URL, recovery-page headers, no secret logging/analytics and trusted manual handoff. Smoke test owner password changes, active-admin recovery, old session denial, one-time redemption and independent protected-gallery access with disposable fixtures only if authorized. Existing fencing enablement and marker-retention gates remain in the consolidated checklist.

## Development verification

| Check | Result |
| --- | --- |
| TypeScript and scoped ESLint | Passed |
| Offline regression suite | 300 passed, 6 development-only skips |
| Focused recovery suite with development PostgreSQL | 5 passed, including competing redemptions, expiry, replacement, active-administrator checks and suspension preservation |
| Development regressions | Event upload quotas: 2 passed; retained-event quotas and pilot admission: 4 passed; private derivative delivery and original downloads: 22 passed |
| Chromium, 390px/768px/1440px | Verified password visibility, invalid current password, re-login, rejection of old sessions at a protected page, API and stale action, administrator confirmation/copy/clear, code replacement, one-time redemption, recovery headers and URL hygiene, and independent protected-gallery access. |

Screenshots (disposable accounts, no passwords or codes shown): mobile password change, desktop administrator issuance, mobile recovery form.

The focused PostgreSQL test verified removal of its own accounts and audit records. The browser cleanup removed four disposable accounts, two synthetic galleries, two fixture-specific gallery-rate rows and three recovery audit rows across the browser runs; PostgreSQL read-back found zero matching fixture records. No files were uploaded and no R2 fixtures were created by these browser runs. The development test server was stopped.

## Remaining limitations

- Recovery depends on a trusted active administrator and independent identity verification. No automated email, OTP, MFA, identity-proofing, client account recovery or ordinary administrator self-recovery was added. The operator still needs a verified handoff channel and a separate administrator break-glass procedure.
- A raw code copied to an operating-system clipboard remains there until replaced or cleared. The application does not recall it from other tools or send it for the administrator. Do not include it in analytics, logs, shared documents or screenshots.
- Production was not inspected or changed. No deployment, push or Vercel reconnection was performed.

## Source references

- [Credentials and JWT callbacks](../src/lib/auth.ts), [authoritative auth guards](../src/lib/auth-guards.ts), [proxy and recovery response headers](../src/proxy.ts), [upload authorization](../src/app/dashboard/events/[id]/actions.ts).
- [Password and recovery transactions](../src/lib/account-security.ts), [profile password form](../src/app/dashboard/profile/PasswordChangeForm.tsx), [administrator recovery control](../src/app/admin/photographers/[id]/RecoveryControl.tsx), [public code redemption page](<../src/app/(auth)/recover/page.tsx>), [focused tests](../tests/account-recovery.test.js).
