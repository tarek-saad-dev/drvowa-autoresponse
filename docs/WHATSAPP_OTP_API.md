# DRVO AutoRespond — WhatsApp OTP API (CUT CLUB integration)

## Purpose
DRVO issues and verifies one-time codes using the WhatsApp account *already connected* to the authenticated business. This is a server-to-server feature, not a public browser API. For CUT CLUB, the paired Cut Salon ERP / Casher server calls DRVO; CUT CLUB only activates the corresponding phone after DRVO confirms verification.

No Meta Cloud API migration or additional WhatsApp account is required. Delivery uses the existing BAILEYS runtime via sendAccountMessage.

## Deployment prerequisites
1. Apply database migration `106_external_whatsapp_otp.sql` before traffic.
2. Set `OTP_HMAC_SECRET` to a cryptographically random secret of at least 32 bytes on the DRVO server; share it with **no** application or browser. Back it up securely: rotating it invalidates outstanding 5-minute codes.
3. Keep existing DRVO→ERP pairing active. The current `inboundApiKey` from pairing is used by the trusted ERP backend for these endpoints; never publish it to front-end JS.
4. Ensure the business's WhatsApp account is connected (ACTIVE). If not, DRVO returns 409.
5. Deploy server and migration, then test with an authorized phone. The endpoints are **not enabled in production simply by merging** until migration, secret, and deployment are complete.

## 1. Request a code
```http
POST https://app.drvotech.com/api/external/v1/otp/send
Authorization: Bearer <DRVO_INBOUND_INTEGRATION_API_KEY>
Content-Type: application/json

{
  "phone": "01012345678",
  "purpose": "CUT_CLUB_SIGNUP",
  "requestId": "e2872d8a-1cd6-4b41-9cc4-fde1f1ea7252"
}
```

Successful response:
```json
{
  "challengeId": "cf15e238-2d67-40e9-8b3c-c6e3748d18ed",
  "status": "SENT",
  "expiresAtUtc": "2026-11-19T12:00:00.000Z",
  "resendAfterSec": 60,
  "idempotentReplay": false
}
```

Use the **same** requestId for network retries; DRVO will return the existing challenge without resending. Use a **new** requestId for a deliberate resend after cooldown.

## 2. Verify a code
```http
POST https://app.drvotech.com/api/external/v1/otp/verify
Authorization: Bearer <DRVO_INBOUND_INTEGRATION_API_KEY>
Content-Type: application/json

{
  "challengeId": "cf15e238-2d67-40e9-8b3c-c6e3748d18ed",
  "phone": "01012345678",
  "purpose": "CUT_CLUB_SIGNUP",
  "code": "123456"
}
```

Success:
```json
{ "verified": true, "phoneNormalized": "201012345678", "purpose": "CUT_CLUB_SIGNUP" }
```

CUT CLUB's server must tie the result to the same pending registration session and update the verified phone **on the backend**. The returned value is not a reusable verification token; never trust a client-supplied `verified: true`.

## Safeguards / semantics
- Random 6-digit codes, HMAC-SHA256 hashed with `OTP_HMAC_SECRET`, never stored in plaintext.
- 5-minute validity; 5 guesses max; successful verify consumes the code exactly once.
- One active code per business + phone + purpose; issuing a new one invalidates the old.
- Persistent SQL rate limits: 60 sec cooldown, 3 requests/hour and 10/day per business + phone + purpose, plus 100/hour per business.
- Multi-tenant isolation via the paired integration ID and the associated DRVO business ID. No `businessId` can be submitted by a caller.
- Outbound messages count against the business's WhatsApp outbound usage entitlement.
- Normalization accepts international numbers and Egyptian local mobile numbers beginning 01.
- Codes must never appear in logs, events, analytics, inbox previews of *API* responses, or persisted request payloads.
- OTP is a transactional/account-access message, not marketing opt-in; **never** infer campaign consent from it.
- For an ambiguous WhatsApp send/timeout, a challenge may be in UNKNOWN state. Retries must reuse the same requestId, not create a second send. The customer may still verify a received code; do not automatically resend.
- Since Baileys uses WhatsApp Web, delivery is subject to WhatsApp availability and account health; sending is not equivalent to handset delivery.
- The first version is limited to active DRVO_ERP integration keys. A general third-party API-key management UI and billing can be added separately.

## Common errors
- 403 invalid/disabled integration key
- 400 INVALID_PHONE, INVALID_OTP
- 409 WHATSAPP_NOT_READY, OTP_NOT_READY, OTP_REQUEST_ALREADY_USED, REQUEST_ID_CONFLICT
- 410 OTP_EXPIRED
- 429 RATE_LIMITED (with Retry-After header)
- 503 OTP_DELIVERY_FAILED / gateway failure / quota or storage errors


## Owner-contact enrollment — test-only contract

The draft owner purpose OWNER_CONTACT_ENROLLMENT is reserved exclusively for PLATFORM_OWNER_OTP. Existing SIGNUP and DRVO_ERP keys cannot send or verify it, and this type cannot authorize ERP routes. It is intentionally unavailable in production runtime even if an environment flag is accidentally set: both NODE_ENV=test and DRVO_OWNER_OTP_ISOLATED_QA=1 are required. No key provisioning UI, production key, configuration, migration, external message or runtime rollout is included. The owner send response echoes normalized phone and purpose, verify echoes the challenge ID; existing response shapes are unchanged. UNKNOWN is not accepted for the owner type. Route tests substitute the auth and delivery services; real WhatsApp delivery and a full provider SQL test remain separate requirements. Any future production activation needs independent security review, dedicated platform key management, durable limits, approved configuration and release.


### Isolated verification gate
The standard Vitest configuration previously excluded src/modules/otp tests. Include them explicitly so legacy crypto, redaction, scope and new route tests actually execute. Reuse the existing disposable CRM SQL runner (migration 106 already applied) for a dedicated OTP integration test with actual bearer-key lookup, route handlers, provider HMAC and SQL challenge storage/locking. Only WhatsApp transport and quota accounting are mocked. The suite refuses any database other than the explicitly flagged hosted loopback crm_ephemeral_ci fixture; no live secrets, sends, or persistent data. The disposable service owns fixture cleanup. This is provider-engine proof when successful, not Casher-to-live-DRVOWA or real WhatsApp delivery.

### UUID round-trip and owner message redaction regression
Previous isolated SQL run 48169249725 failed one of three tests: SQL Server returned an uppercase ChallengeID on idempotent replay whereas randomUUID returned lowercase on initial send. This is a real wire/HMAC consistency defect, not a test-only mismatch. Reuse the existing normalizeUuid helper for the replay response, HMAC business/challenge inputs and owner verify echo. Original generated lowercase UUID HMAC inputs remain unchanged; no database migration or outstanding challenge rewrite. The real SQL concurrency test now requires successful uppercase verification and a canonical lowercase response, with only one consumption. Extend existing mirrored outbound OTP redaction to the exact new owner enrollment message format; add tests for both changes. Previous standard validation 48169248976 passed 943 tests (137 skipped), including actual discovery of the 13 OTP unit/route tests; the new commit still requires fresh CI and SQL proof. Production remains disabled.

### Cross-repository HTTP boundary (isolated)
The provider SQL workflow additionally checks out exact public Casher commit 351ec2f1552ad627cdd2703d754575b808e520c7 using sparse checkout and no persisted credentials. A loopback HTTP bridge dispatches to actual DRVOWA OTP handlers with real bearer lookup/SQL/HMAC; the imported actual Casher QA client (not a duplicate) exercises send, retry, wrong key, wrong code, cooldown, uppercase challenge verification and consumed-code denial. The provider test replaces WhatsApp transport and billing quota, and the Casher contact persistence proof remains its separate disposable SQL workflow. No production SSH secret is passed to preflight (removed redundant secret interpolation). Temporary checkout removed on all outcomes; hosted runner service owns DB cleanup. This does not prove live Next deployment, real handset delivery, or a complete production owner recovery flow.

### Separate password-recovery OTP purpose (test only)
PLATFORM_OWNER_RECOVERY_OTP authorizes only OWNER_PASSWORD_RECOVERY and requires the existing test-mode gate plus DRVO_OWNER_RECOVERY_OTP_QA=1. Existing ERP/signup/enrollment keys cannot invoke it; recovery key cannot invoke enrollment or ERP. Reuse SQL/HMAC challenge engine, canonical response, rate limits and one-time consumption; UNKNOWN cannot verify. Redact the dedicated Arabic recovery text from mirrored Inbox. Cross-repo fixture now pins Casher fa09c619d51f66f61f7304d57bce9b3c8ead306f and exercises both fixed-purpose client factories with separate synthetic keys against actual SQL provider handlers via loopback. No production key, config, route activation, real WhatsApp or quota test. No single combined Casher password-reset SQL + DRVOWA SQL end-to-end test yet. Fresh CI required.