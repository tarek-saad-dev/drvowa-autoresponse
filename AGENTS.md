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
