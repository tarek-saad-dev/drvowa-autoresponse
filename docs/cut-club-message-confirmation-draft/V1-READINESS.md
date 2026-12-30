# Fixed V1 message-confirmation readiness receipt

Source-only review. Existing platform SUPER_ADMIN authorization required via server session, re-checked against active platform membership. Endpoint GET /api/admin/whatsapp/cut-v1-readiness accepts no query parameters. It is a fixed sibling of existing WhatsApp admin operational alerts, not a public endpoint or new role. Runtime ingress and group-finance bearer tokens are not accepted or reused. Without an authorized existing SUPER_ADMIN session, the evidence is unavailable; do not substitute another credential.

Success is exactly four Boolean keys:
- v1FlagEnabled: exact ambient running process environment bit (not admission state; hard OFF gate is separate).
- requiredScopeConfigComplete: result of canonical V1 UUID and destination syntax parser independent of flag; it does not verify actual receiver ownership.
- exactTableExists: exact dbo user table, wrong-type/name object fails closed, absence requires approved metadata visibility (database VIEW DEFINITION or db_owner).
- activePendingOrConfirmed: fixed existence of unexpired PENDING or CONFIRMED row; no rows/IDs/counts returned.

The source reads actual process configuration and uses the same shared provider transaction pool as real V1 service, verifies actual DB_NAME() matches configured database without exposing the name, and repeats metadata check around fixed read-only presence query. Malformed evidence, wrong database, unavailable permissions or SQL failures return generic 503, no partial result or raw logs. Responses are private/no-store. This is point-in-time evidence; no migration, repair, cleanup or activation is authorized by it. Exact running revision must be independently pinned by official deployment receipt and operator evidence, not inferred from the four booleans.

This draft extracts existing config syntax into a pure shared function without changing V1 activation behavior. Separate #240 hard-OFF source change needs deliberate rebase of the small config function preserving literal hard gate and shared parser before combined release. No production changes or calls in this draft. Disposable isolated SQL test only; same existing V1 draft schema is used there and must not be manually applied to production.
