import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { closePool, query, sql } from "@/lib/db";
import { requireBusinessMembership, requireActiveBusinessId } from "@/lib/tenancy";
import { createSession, getSessionById } from "@/modules/auth/session";
import { signup } from "@/modules/auth/service";
import { createBusiness, listBusinessesForUser } from "@/modules/businesses/service";
import { insertBusinessMember, getMembership } from "@/modules/businesses/repository";
import { upsertPlatformAdmin } from "@/modules/platform-admin/service";
import { previewOwnershipTransfer, commitOwnershipTransfer, verifyTransferAdminPassword } from "@/modules/platform-admin/ownership-transfer";
import { clearTestCookies } from "../helpers/cookies";

const isolated = process.env.DRVO_TEST_ISOLATED_DB === "1" && /test|isolated/i.test(process.env.DB_NAME ?? "");
const password = "SyntheticOnly-Password123!";
const uuid = (name: string, value: string) => ({ name, type: sql.UniqueIdentifier, value });
async function user() {
  clearTestCookies();
  return signup({ email: randomUUID() + "@example.com", password, fullName: "Synthetic owner" });
}
async function business(ownerUserId: string) {
  return createBusiness({ ownerUserId, name: "Ownership test " + randomUUID(), category: "salon", countryCode: "EG", locale: "ar-EG", timezone: "Africa/Cairo" });
}
async function snapshot(businessId: string) {
  const data: Record<string, unknown> = {};
  for (const table of ["TblBusiness", "TblAgent", "TblKnowledgeItem", "TblChannelConnection", "TblMessage", "TblSubscription", "TblPricingCreditWallet", "TblBillingInvoice"]) {
    data[table] = (await query("SELECT * FROM dbo." + table + " WHERE BusinessID = @id ORDER BY BusinessID", [uuid("id", businessId)])).recordset;
  }
  return data;
}

describe.runIf(isolated)("workspace ownership transfer on isolated SQL", () => {
  afterAll(async () => { vi.unstubAllEnvs(); clearTestCookies(); await closePool(); });
  it("transfers existing workspace, rejects stale previews, rolls back audit failure and restores prior membership", async () => {
    vi.stubEnv("DRVO_OWNERSHIP_TRANSFER_SECRET", "");
    vi.stubEnv("EMAIL_PROVIDER", "");
    const old = await user(), target = await user(), admin = await user(), other = await user();
    await upsertPlatformAdmin({ userId: admin.user.userId, role: "SUPER_ADMIN" });
    await verifyTransferAdminPassword(admin.user.userId, password);
    await expect(verifyTransferAdminPassword(admin.user.userId, "wrong")).rejects.toThrow();
    const b = await business(old.user.userId);
    const oldOther = await business(old.user.userId), targetOther = await business(target.user.userId);
    await insertBusinessMember({ businessId: b.businessId, userId: target.user.userId, role: "MEMBER" });
    await insertBusinessMember({ businessId: b.businessId, userId: other.user.userId, role: "OWNER" });
    const session = await createSession({ userId: old.user.userId, activeBusinessId: b.businessId });
    const otherSession = await createSession({ userId: old.user.userId, activeBusinessId: oldOther.businessId });
    await query(`INSERT INTO TblAgent (BusinessID, Name, RoleTitle, Language) VALUES (@id,N'Synthetic',N'Agent',N'ar');
      INSERT INTO TblChannelConnection (BusinessID,Channel,Provider,Status) VALUES (@id,N'WHATSAPP',N'BAILEYS',N'ACTIVE');
      IF NOT EXISTS (SELECT 1 FROM TblPricingCreditWallet WHERE BusinessID=@id)
        INSERT INTO TblPricingCreditWallet (BusinessID,AvailableReplies) VALUES (@id,37);`, [uuid("id", b.businessId)]);
    const channel = (await query<{ ChannelConnectionID: string }>(
      "SELECT ChannelConnectionID FROM TblChannelConnection WHERE BusinessID=@id", [uuid("id", b.businessId)]
    )).recordset[0].ChannelConnectionID;
    const contact = randomUUID(), conversation = randomUUID(), message = randomUUID(), knowledge = randomUUID();
    await query(`INSERT INTO dbo.TblKnowledgeBase (KnowledgeBaseID,BusinessID,Name) VALUES (@knowledge,@id,N'Synthetic training');
      INSERT INTO dbo.TblKnowledgeItem (KnowledgeBaseID,BusinessID,Category,Title,Content)
      VALUES (@knowledge,@id,N'ABOUT',N'Synthetic',N'Training content');
      INSERT INTO dbo.TblContact(ContactID,BusinessID,ChannelConnectionID,ExternalContactKey,PhoneNormalized)
      VALUES(@contact,@id,@channel,N'201001234567@s.whatsapp.net',N'201001234567');
      INSERT INTO dbo.TblConversation(ConversationID,BusinessID,ChannelConnectionID,ContactID)
      VALUES(@conversation,@id,@channel,@contact);
      INSERT INTO dbo.TblMessage(MessageID,BusinessID,ConversationID,ChannelConnectionID,ContactID,Direction,Provider,ProviderMessageID,ContentType,TextContent,ReceivedAtUtc)
      VALUES(@message,@id,@conversation,@channel,@contact,N'INBOUND',N'baileys',@provider,N'TEXT',N'Synthetic message',SYSUTCDATETIME());`,
      [uuid("id", b.businessId),uuid("channel",channel),uuid("contact",contact),uuid("conversation",conversation),uuid("message",message),uuid("knowledge",knowledge),
        {name:"provider",type:sql.NVarChar(256),value:"ownership-test-"+message}]);
    const before = await snapshot(b.businessId);
    expect(before.TblMessage).toHaveLength(1);
    expect(before.TblKnowledgeItem).toHaveLength(1);
    expect(before.TblAgent).toHaveLength(1);
    expect(before.TblChannelConnection).toHaveLength(1);
    expect(before.TblSubscription).not.toHaveLength(0);
    const p = { businessId: b.businessId, actorUserId: admin.user.userId, sessionId: admin.session.sessionId,
      sourceEmail: old.user.email, destinationEmail: target.user.email, reason: "Synthetic customer approval" };
    await expect(previewOwnershipTransfer({ ...p, destinationEmail: p.sourceEmail })).rejects.toThrow();
    const pairing = randomUUID();
    await query(`INSERT INTO dbo.TblIntegrationPairing (IntegrationPairingID,BusinessID,PairingCodeHash,ExpiresAtUtc,CreatedByUserID)
      VALUES (@pairing,@id,@hash,DATEADD(minute,10,SYSUTCDATETIME()),@owner)`,
      [uuid("pairing",pairing),uuid("id",b.businessId),uuid("owner",old.user.userId),{name:"hash",type:sql.NVarChar(128),value:pairing}]);
    await expect(previewOwnershipTransfer(p)).rejects.toThrow();
    await query("UPDATE dbo.TblIntegrationPairing SET UsedAtUtc=SYSUTCDATETIME() WHERE IntegrationPairingID=@id",[uuid("id",pairing)]);
    const challenge = await previewOwnershipTransfer(p);
    const commit = { ...p, operationId: challenge.operationId, issuedAt: challenge.issuedAt,
      snapshotVersion: challenge.snapshotVersion, adminPassword: password, customerAuthorizationConfirmed: true };
    await expect(commitOwnershipTransfer({ ...commit, snapshotVersion: "x".repeat(43) })).rejects.toThrow();
    await expect(commitOwnershipTransfer({ ...commit, customerAuthorizationConfirmed: false })).rejects.toThrow();
    await expect(commitOwnershipTransfer({ ...commit, adminPassword: "wrong" })).rejects.toThrow();
    await expect(previewOwnershipTransfer({ ...p, actorUserId: old.user.userId, sessionId: old.session.sessionId })).rejects.toThrow();
    await expect(commitOwnershipTransfer({ ...commit, sessionId: old.session.sessionId })).rejects.toThrow();
    // Also reject if an independent API credential is activated after approvals.
    const integration = randomUUID();
    await query(`INSERT INTO dbo.TblIntegration (IntegrationID,BusinessID,Type,Status,InboundApiKeyHash)
      VALUES (@integration,@id,N'DRVO_ERP',N'ACTIVE',@hash)`,
      [uuid("integration",integration),uuid("id",b.businessId),{name:"hash",type:sql.NVarChar(128),value:integration}]);
    await expect(commitOwnershipTransfer(commit)).rejects.toThrow();
    await query("UPDATE dbo.TblIntegration SET Status=N'INACTIVE' WHERE IntegrationID=@id",[uuid("id",integration)]);
    vi.stubEnv("DRVOWA_TEST_AUDIT_FAIL", "1");
    try { await expect(commitOwnershipTransfer(commit)).rejects.toThrow("forced audit failure"); }
    finally { vi.stubEnv("DRVOWA_TEST_AUDIT_FAIL", "0"); }
    expect(await getMembership({ businessId: b.businessId, userId: old.user.userId })).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    expect(await getMembership({ businessId: b.businessId, userId: target.user.userId })).toMatchObject({ role: "MEMBER", status: "ACTIVE" });
    expect(await getSessionById(session.session.sessionId)).toMatchObject({ activeBusinessId: b.businessId });
    const outcomes = await Promise.allSettled([commitOwnershipTransfer(commit), commitOwnershipTransfer(commit)]);
    expect(outcomes.filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect(await snapshot(b.businessId)).toEqual(before);
    await expect(requireBusinessMembership(old.user.userId, b.businessId)).rejects.toThrow();
    await expect(requireActiveBusinessId({ userId: old.user.userId, activeBusinessId: b.businessId })).rejects.toThrow();
    expect(await requireBusinessMembership(target.user.userId, b.businessId)).toMatchObject({ role: "OWNER" });
    expect(await requireBusinessMembership(other.user.userId, b.businessId)).toMatchObject({ role: "OWNER" });
    expect(await getSessionById(session.session.sessionId)).toMatchObject({ activeBusinessId: null, revokedAtUtc: null });
    expect(await getSessionById(otherSession.session.sessionId)).toMatchObject({ activeBusinessId: oldOther.businessId });
    expect((await listBusinessesForUser(target.user.userId)).map(x => x.businessId)).toContain(targetOther.businessId);
    expect((await listBusinessesForUser(old.user.userId)).map(x => x.businessId)).toEqual([oldOther.businessId]);
    await expect(commitOwnershipTransfer(commit)).rejects.toThrow();
    const reverse = { ...p, sourceEmail: p.destinationEmail, destinationEmail: p.sourceEmail, rollback: true };
    const c = await previewOwnershipTransfer(reverse);
    await commitOwnershipTransfer({ ...reverse, operationId: c.operationId, issuedAt: c.issuedAt,
      snapshotVersion: c.snapshotVersion, adminPassword: password, customerAuthorizationConfirmed: true });
    expect(await requireBusinessMembership(old.user.userId, b.businessId)).toMatchObject({ role: "OWNER" });
    expect(await requireBusinessMembership(target.user.userId, b.businessId)).toMatchObject({ role: "MEMBER" });
    expect(await snapshot(b.businessId)).toEqual(before);
    const audit = await query("SELECT AuditEventID FROM TblAuditEvent WHERE BusinessID=@id AND Action=N'business.ownership.transfer'", [uuid("id", b.businessId)]);
    expect(audit.recordset).toHaveLength(2);
  }, 120_000);

  it("creates a missing destination membership, then reverses without granting residual access", async () => {
    vi.stubEnv("DRVO_OWNERSHIP_TRANSFER_SECRET", "");
    vi.stubEnv("EMAIL_PROVIDER", "");
    const old = await user(), target = await user(), admin = await user();
    await upsertPlatformAdmin({ userId: admin.user.userId, role: "SUPER_ADMIN" });
    const b = await business(old.user.userId);
    const p = { businessId: b.businessId, actorUserId: admin.user.userId, sessionId: admin.session.sessionId,
      sourceEmail: old.user.email, destinationEmail: target.user.email, reason: "Synthetic transfer" };
    const c = await previewOwnershipTransfer(p);
    await commitOwnershipTransfer({ ...p, operationId: c.operationId, issuedAt: c.issuedAt,
      snapshotVersion: c.snapshotVersion, adminPassword: password, customerAuthorizationConfirmed: true });
    expect(await requireBusinessMembership(target.user.userId, b.businessId)).toMatchObject({ role: "OWNER" });
    const reverse = { ...p, sourceEmail: p.destinationEmail, destinationEmail: p.sourceEmail, rollback: true };
    const r = await previewOwnershipTransfer(reverse);
    await commitOwnershipTransfer({ ...reverse, operationId: r.operationId, issuedAt: r.issuedAt,
      snapshotVersion: r.snapshotVersion, adminPassword: password, customerAuthorizationConfirmed: true });
    expect(await requireBusinessMembership(old.user.userId, b.businessId)).toMatchObject({ role: "OWNER" });
    await expect(requireBusinessMembership(target.user.userId, b.businessId)).rejects.toThrow();
  }, 120_000);
});
