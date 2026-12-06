# Admin workspace ownership transfer (draft release gate)

Closes #206 only after the following gates. This draft uses the current workspace ID and the existing membership, session and audit tables. No new dependency, migration or copied workspace data.

- Configure a dedicated random secret (at least 32 random bytes, base64url encoded) as DRVO_OWNERSHIP_TRANSFER_SECRET using the existing protected production environment mechanism. Never commit or log it. Rotating it invalidates outstanding approvals. Without a configured secret and actual SMTP/Resend delivery, the operation fails closed.
- Confirm both owners control their mailboxes; approval codes are specific to the workspace, emails, membership state, requesting admin/session, reason and 15-minute window. No password reset or user creation.
- Current single-process rate limiter is reused. Verify deployment topology; distributed durable throttling is needed if multiple instances can receive admin requests.
- Verify app DB principal can update business memberships and session active workspace and insert the audit event. Do not broaden grants blindly.
- Review all business-scoped APIs, websocket/runtime paths, integration/API-key and user-scoped records for stale access and user-linked data. In-flight operations authorized before transfer may finish; assess fencing requirements.
- Run typecheck, full tests, production build, isolated SQL transaction tests (existing/new target membership, simultaneous requests, replay, stale state, forced audit failure, other workspace access, existing owner, failed delivery, and old session access); browser E2E on an isolated workspace. Compare message/training counts, plan/period, wallet, invoices, channel/runtime identity before and after.
- Reversal: initiate a new dual-approved transfer in the opposite direction. If the prior destination was already a member, an exact rollback must restore its previous role/status from the audit metadata instead of deactivating it. Exact rollback UI is not implemented in this draft.
- Do not merge or deploy before isolated SQL and access-control review. No real customer ownership transfer as a smoke test.
