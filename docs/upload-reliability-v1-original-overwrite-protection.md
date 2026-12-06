# Upload Reliability V1 original overwrite protection

Both browser uploaders use the same authorized registration action. It signs a 900-second R2 PUT for the existing original key layout with `If-None-Match: *` and the registered `Content-Type`. Registration rejects the URL if either header is absent from `X-Amz-SignedHeaders`. With the installed SDK, the signed header list is `content-type;host;if-none-match`. The browser supplies the two returned headers and sets the host from the URL.

On HTTP 412, the browser asks the existing verification action to check the original with HEAD, even if another request has already verified the row. A missing object, metadata mismatch, or failed storage check leaves the upload UI in its error state. A matching object can be acknowledged under the existing identity rules. Size and MIME metadata do not prove that two files contain identical bytes. No object is deleted or replaced during recovery. [Cloudflare conditional write behavior](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)

The application has one original PUT signer. The other application PUTs write derived WebP files. Development benchmark and diagnostic scripts use direct SDK writes for their own fixtures outside the browser upload path.

## Before rollout

- On the development originals bucket, `gallery-storage-dev`, allow `PUT` from the approved local app origin, such as `http://localhost:3000`, with `Content-Type` and `If-None-Match` in the rule's `AllowedHeaders`.
- Apply the same header allowance for `PUT` from the exact production app origin on `gallery-originals-prod`. Retain other required rules and origins. Check that the effective policy admits both headers, including when the policy uses a wildcard. Add the request header under `AllowedHeaders`. [Cloudflare CORS configuration](https://developers.cloudflare.com/r2/buckets/cors/)
- Check that preflight succeeds and the browser can read the actual 412 status. If the browser sees a CORS or network error instead, the conflict-specific verification path cannot run.
- Replace every deployment that can still issue unconditional PUT URLs, including traffic routed to older revisions. Previously issued URLs remain usable for up to 900 seconds from issuance, and a transfer started within that window may still be in flight when it expires. Allow that issuance window and any in-flight transfers to drain before treating affected keys as protected. Rolling back to an unconditional signer can reopen the window.
- Refresh any stale upload tabs before retrying after rollout. An older uploader that receives a new URL but omits the required condition cannot use that URL successfully.

## Verification evidence

Offline tests inspect real SDK-generated signatures using synthetic credentials and exercise both uploaders with mocked transport, including verification of matching and mismatched stored metadata.

On 28 November 2026, live checks against the development originals bucket passed after the operator added the conditional header allowance. Chromium from `http://localhost:3000` observed a 204 preflight, a 200 creation and a 412 overwrite rejection. The original SHA-256 and object metadata remained unchanged. Direct requests with a missing or altered signed condition returned 403 for fresh keys. Two concurrent browser PUTs produced one 200 and one 412, and the stored bytes matched the successful request. All four disposable keys were confirmed absent after cleanup.

Verify the effective production CORS rule and browser-visible response after rollout using an operator-approved disposable upload. Production CORS and rollout behavior were outside the development check.
