# WhatsApp live readiness — controlled rollout

## Default state

Migrations 117–123 are additive and the singleton is disabled by default. Do not set pilot environment flags or activate a number on production until a recoverable backup and rollback have been verified and the isolated SQL integration suite passes.

## Before any real send

- Use a dedicated DRVO diagnostic account (not a customer account or shared OTP number), explicitly approved for receiving synthetic replies. Confirm the linked phone independently in Admin. Do not disable a real customer's AI or unlink any session for this test.
- Both accounts must already have history import disabled and active unlimited entitlements; the pilot is intentionally limited to one approved business. No automatic enablement for finite plans.
- Confirm runtime message IDs, live callbacks, delivery ACK support and sync behavior with the deployed runtime. Exact classified inbound receipt IDs remain excluded after the seven-day attempt retention while those receipts exist. Both directions also have exact SHA-256 replay markers reserved before transport. Markers store only a 32-byte digest and two timestamps, capped at 30,000 rows (new sends fail closed at capacity). Retain these minimal identities while history replay is possible, rather than delete and reintroduce synthetic content. Pilot requires history import explicitly disabled on both accounts, blocking unscoped chat metadata in the existing sync path. Do not change customer history settings automatically. Runtime replay behavior still needs a real test; do not enable broad rollout. The existing worker prunes at most 200 expired synthetic attempts per hour; no new service.
- Confirm production backup restore evidence and application rollback SHA. Keep all pilot gates off during the initial code deployment.
- Verify app/worker services and readiness endpoint, migration status, runtime connection and disk before/after release. Do not modify or delete existing sessions or user data.
- Only when the above is satisfied: configure server-side DRVO_LIVE_TEST_CONTROLLED_PILOT, DRVO_LIVE_TEST_TRANSPORT_PILOT, DRVO_LIVE_TEST_AI_PILOT, DRVO_LIVE_TEST_REPLY_PILOT, DRVO_LIVE_TEST_PILOT_BUSINESS_ID and DRVO_LIVE_TEST_DIAGNOSTIC_ACCOUNT_KEY, then use Admin to save/verify the dedicated number and activate the pilot. Never print environment contents or secrets.
- Use the authorized owner's dashboard to initiate one test. Compare outbound, inbound and AI receipt proof; inspect isolated counts without logging message bodies or phone numbers. No green status based only on a connected socket.

## Stop conditions

Disable from Admin first (revision invalidates pending evidence), then disable server pilot flags when safe. In-flight sends may complete; do not retry uncertain sends. Preserve production data and auth sessions. Any non-pilot tenant activity, ordinary inbox pollution, unexplained receipt, or quota inconsistency is a stop condition.

The SQL integration suite simulates transport observations; it does not prove WhatsApp delivery or the production AI provider. No production rollout or broad readiness claim is warranted from CI alone.
