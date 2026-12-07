# Upload Reliability V1 upload recovery and original overwrite protection

Upload Reliability V1 closed on 28 November 2026 at commit `ec5983dc434a5ceeb0759ad5eee969614bd86c45`. [Original Upload Reliability V1 production deployment](https://vercel.com/divyang-pipaliyas-projects/gallery/BdDd7ZdMhoLHuKUF6pKrp5bYbo8Y)

Both browser uploaders use the same authorized registration action. It signs a 900-second R2 PUT for the existing original key layout with `If-None-Match: *` and the registered `Content-Type`. Registration rejects the URL if either header is absent from `X-Amz-SignedHeaders`. With the installed SDK, the signed header list is `content-type;host;if-none-match`. The browser supplies the two returned headers and sets the host from the URL.

On HTTP 412, the browser asks the existing verification action to check the original with HEAD, even if another request has already verified the row. A matching object can be acknowledged under the existing identity rules. Confirmed absence and metadata mismatch withhold success. Temporary verification failures can retry the check. Recovery preserves existing objects. [Cloudflare conditional write behavior](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)

The application has one original PUT signer. The other application PUTs write derived WebP files. Development benchmark and diagnostic scripts use direct SDK writes for their own fixtures outside the browser upload path.

## Upload recovery

- An ambiguous PUT outcome triggers verification before any retransmission. Resending after that failure requires confirmed absence and a retryable transfer outcome. After an accepted PUT or HTTP 412, automatic retries check verification only. The photo ID and original key carry across attempts.
- An upload cycle allows one initial attempt and up to two automatic retries, with default backoffs of 2 and 5 seconds. The four-slot bulk queue releases the active slot during backoff. The manual Retry control starts a new bounded cycle after exhaustion.
- The 60-second XHR watchdog starts with the request, renews when uploaded bytes increase, and stays armed while waiting for the response after the last byte. Cancellation and unmount clear timers and stop follow-up work. The verification HEAD request has a 15-second deadline across SDK retries.
- The uploader shows structured, sanitized explanations and recovery steps for network interruption, inactivity, storage or verification errors, validation and access restrictions, metadata mismatch, and retry exhaustion.
- **Check upload** verifies an interrupted `PENDING` photo. A valid original can advance it to `UPLOADED` and hand it to processing. Confirmed absence offers **Select original**, which validates the selected file against the explicit photo record and preserves the original key. Reselection replaces a stale failed queue item for the same filename and size when its registration response did not supply a photo ID.
- Registration and verification distinguish recognized transient Prisma failures from permanent or unknown failures. The classification covers confirmed transaction expiry and acquisition timeouts, and accepts a transaction-not-found outcome only when the current transaction reached its deadline. Both actions use scoped interactive transaction options of 5 seconds for acquisition and 15 seconds for execution.

## CORS and older deployments

- On the development originals bucket, `gallery-storage-dev`, allow `PUT` from the approved local app origin, such as `http://localhost:3000`, with `Content-Type` and `If-None-Match` in the rule's `AllowedHeaders`.
- Apply the same header allowance for `PUT` from the exact production app origin on `gallery-originals-prod`. Retain other required rules and origins. Check that the effective policy admits both headers, including when the policy uses a wildcard. Add the request header under `AllowedHeaders`. [Cloudflare CORS configuration](https://developers.cloudflare.com/r2/buckets/cors/)
- Check that preflight succeeds and the browser can read the actual 412 status. If the browser sees a CORS or network error instead, the conflict-specific verification path cannot run.
- Replace every deployment that can still issue unconditional PUT URLs, including traffic routed to older revisions. Previously issued URLs remain usable for up to 900 seconds from issuance, and a transfer started within that window may still be in flight when it expires. Allow that issuance window and any in-flight transfers to drain before treating affected keys as protected. Rolling back to an unconditional signer can reopen the window.
- Refresh any stale upload tabs before retrying after rollout. An older uploader that receives a new URL but omits the required condition cannot use that URL successfully.

## Validation evidence

### Automated and development validation

- 76 upload reliability tests, 78 processing regression tests, 18 admin and diagnostic tests, and 69 Gate 2 regression checks passed. TypeScript, scoped ESLint, and the isolated offline production build passed. Offline signing tests used the actual SDK with synthetic credentials.
- All planned local manual scenarios passed, including normal seven-photo bulk upload, recovery from a real temporary database verification failure, recovery from a blocked R2 request, three-attempt exhaustion and manual retry, and interrupted `PENDING` recovery through both explicit reselection and checking an already stored original. Development recovery fixture cleanup was verified.

On 28 November 2026, live checks against the development originals bucket passed after the operator added the conditional header allowance. Chromium from `http://localhost:3000` observed a 204 preflight, a 200 creation and a 412 overwrite rejection. The original SHA-256 and object metadata remained unchanged. Direct requests with a missing or altered signed condition returned 403 for fresh keys. Two concurrent browser PUTs produced one 200 and one 412, and the stored bytes matched the successful request. All four disposable keys were confirmed absent after cleanup.

### Production validation

- Vercel completed the production deployment for `ec5983dc434a5ceeb0759ad5eee969614bd86c45`. The production CORS preflight returned HTTP 204 and allowed `PUT`, `content-type`, and `if-none-match` from the production origin.
- The operator observed a successful seven-photo bulk upload and successful automatic recovery after a network interruption. The recovery reused the same original object ID, and eight photographs reached READY.
- The operator confirmed that a production presigned URL contained `content-type;host;if-none-match` in `X-Amz-SignedHeaders`. A browser-based conditional PUT with different image bytes against a disposable production original returned HTTP 412.

## Remaining limitations and next milestone

- An independent production SHA-256 and object metadata comparison was outside the production test. The disposable production manual test data remains in place.
- The seven identified historical writers were retired during the 6 December Performance V1 cutover. Their 900-second signing windows elapsed and the operator confirmed direct legacy uploads had settled.
- Matching filename, size, and MIME type establish metadata compatibility. A byte comparison or content hash is required to establish content equality.
- Large-scale production upload performance remains untested. Database-dependent response latency remains a concern. A lost database commit acknowledgement can delay the processing handoff until an existing recovery path observes the committed `UPLOADED` row.
- Automatic stale `PENDING` cleanup and resumable multipart uploads remain deferred. The npm `cache-dir` and `allowScripts` warnings remain maintenance items.

**Follow-on milestone:** Database and Dashboard Performance V1 completed its production cutover on 6 December 2026. Its independent synthetic smoke passed upload, READY processing, derivative delivery, and original SHA-256 verification. The controlled production comparison remains deferred. [Performance V1 status and evidence](../current-state.md#database-and-dashboard-performance-v1-milestone-closed-on-6-december-2026)
