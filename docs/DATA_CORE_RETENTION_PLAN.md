# Independent retention — phase 5A (draft)

Existing combined retention worker remains unchanged. The independent plan is NOT deletion consent or an entitlement. Three nullable columns on existing TblWhatsAppRetentionPreference, no new table. Existing accounts have no independent plan by default. The owner-only endpoint GET/PUT /api/channels/whatsapp/privacy/retention/plan returns PLAN_ONLY and exposes whether legacy automatic consent exists. Strict input; no activation, no tenant ID accepted from browser; changes serialized using existing tenant privacy lock.

GET with preflight=1 uses saved durations and one aggregate query scoped to the business and WhatsApp. Counts age candidates and known active AI blockers, including hidden retained content. Historical age uses original provider time only when present and not later than ingestion; fallback counts reported. Preflight cannot authorize deletion; all rows remain untouched, including known-unblocked candidates. Rate limits reuse existing preview budget. No schedule, no new daemon, no per-message writes. Existing legacy consent is neither replaced nor silently disabled.

Next gates:
- Verify recoverable SQL/media backup and isolated restore; migrations 117/118 must be coordinated before 119.
- Audit unresolved outbound work, all derived content, media queue references and every import/update writer. Text-expiry fence separate from full-content PrivacyPurgedAtUtc. Media-expiry fence requires compatible manifest rollout.
- Add explicit scoped owner consent, policy-version fencing, bounded transactional batches, queue and post-commit file deletion, and regression tests for reset, reimport, rollback, active jobs, retry, cross-tenant/shared references.
- No live expiry until all gates pass; never activate via this plan API. UI integration follows storage-budget PR to avoid divergent settings panels. Do not run new schema on production before verified backup/restore.
