<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->


# DRVO production data safety

- Read-only evidence first. Do not delete active production data, auth sessions, media, or logs, or alter SQL recovery model without explicit authorization and a tested recovery plan.
- No backup artifacts without a purpose, expiration policy and verified recovery destination; do not remove prior backups before a recoverable offsite copy and restore-chain check.
- Keep capacity checks bounded and aggregate-only; no credentials, phone numbers, message content or tenant identifiers in shared diagnostics. Prefer the existing workers and SQL pool conventions; no new persistent daemon merely for monitoring.
- Never treat a recorded backup or a green deployment as restore proof. See docs/BACKUP_RESTORE.md; verify health and actual recovery evidence before claiming completion.

## DRVO central infrastructure reference

- Authorized operators consult the private `tarek-saad-dev/drvo-infrastructure` repository, its `AGENTS.md`, `DATABASE_ACCESS.md` and `projects/registry.json` for verified project mapping and approved operations. Stop if access or mapping is missing.
- Owner policy: routine task-scoped review, merge and deployment are authorized without separate human approval when technical gates pass. Follow the current central `AGENTS.md`; older human-only routine merge/deploy rules are superseded. Preserve migration, data safety, review, rollback and credential boundaries. Never give untrusted jobs production credentials.
- Do not copy passwords, connection strings, host credentials, private registry contents or production data into this repository, issues or logs. Use approved private operations and bounded project-scoped diagnostics; prefer read-only database grants. Require explicit approval and verified recovery for destructive data actions and schema migrations.

The explicit policy-only paths in `.github/workflows/deploy-production.yml` do not trigger a runtime deployment. Runtime changes retain the existing deployment workflow and SQL backup/recovery gates. Do not use a policy-only change to restart services or trigger an unrelated deployment. This does not authorize changes to database backup policy or production data.
