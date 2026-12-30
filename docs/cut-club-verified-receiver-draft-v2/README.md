# Versioned provider route shells — HARD OFF
Successor to provider draft #234 and Casher #978; no production feature activation. The exact paired synthetic provider/Casher acceptance remains preserved on #234.

## Canonical paths
- POST /api/external/v2/otp/message-confirmation/start body {tenantId,requestId,phone,purpose}.
- POST /api/external/v2/otp/message-confirmation/consume same body plus challengeId.
- All UUIDs canonical lowercase; exact response contract as #234. PENDING is only {status:"PENDING",verified:false}; consumed proof is exact one-use persisted receipt.

Both production route shells deny before body parsing, authentication datastore access, mapping resolution, SQL, provider, or inbound runtime. Missing/malformed Bearer syntax gives 401; well-formed syntax is not authentication and always gets 503 no-store while hard OFF (even if legacy or v2 env flags are true). No test-only factory is imported into HTTP routes. Production assembly and activation require separately reviewed code.

## Canonical verified receiver mapping (UNREGISTERED)
Current channel rows expose maskedPhone and externalAccountKey, not a verified canonical self-phone. Never infer from those fields, request JSON, or a configured destination guess. The separate mapping draft stores independently observed direct self-JID, exact destination derived from it, external tenant, authenticated integration, business/channel/account pair, evidence digest, verified observation time/expiry, verifier key ID and signature. Only the approved independent owner verifier may attest self-identity on the authorized live runtime control plane, after validating actual linked account and its ownership. Customer inbound messages cannot attest receiver identity. Unknown LID, group/broadcast, masked values and stale/mismatched keys fail closed.
 
The pure validator checks the Ed25519 signature on a versioned canonical payload, using a separately pinned trusted public key, never a key chosen by the evidence or HTTP client. The private signing key remains outside the provider HTTP service. Signed scope must equal identity derived from an OTP-scope-authenticated integration, reviewed external tenant enrollment and exact active channel/account lookup. A mapping expires within 5 minutes of observation; channel change/revocation invalidates it. Operator config alone does not establish ownership. The unregistered schema is design only; no production reader/writer, signed attestation issuer or private key is installed.

Before future enablement, actual versioned routes must use the existing OTP-scoped bearer authentication and strict bounded JSON schemas from the isolated adapter, resolve precisely one active verified enrollment, check the pinned trusted verifier and current live account, use the persisted proof writer atomically, and prove inbound dispatcher privacy and cross-version admission. The signed mapping needs independent real receiver ownership evidence and coordinated migration registration, plus paired staging and review. This draft deliberately does not bypass those gates.
