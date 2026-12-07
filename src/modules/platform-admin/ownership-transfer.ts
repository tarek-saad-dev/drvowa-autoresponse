import { randomUUID } from "node:crypto";
import { query, sql, withTransaction, type TransactionClient } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/tenancy/errors";
import { writeAuditEvent } from "@/modules/audit/service";
import { getEmailProvider, isEmailDeliveryEnabled } from "@/modules/auth/email-provider";
import { verifyPassword } from "@/modules/auth/password";
import { matchesTransferCode, proofIsFresh, transferCode, TRANSFER_TTL_MS, type TransferProof } from "./ownership-transfer-proof";

type DB = Pick<TransactionClient, "query">;
type Identity = {
  UserID: string; Email: string; UserStatus: string;
  MemberID: string | null; Role: string | null; MemberStatus: string | null;
  IsPlatformAdmin: boolean;
};
type RequestFields = {
  businessId: string; actorUserId: string; sessionId: string;
  sourceEmail: string; destinationEmail: string; reason: string; rollback?: boolean;
};
type CommitFields = RequestFields & {
  operationId: string; issuedAt: number; sourceCode: string; destinationCode: string;
};

const uuid = (name: string, value: string) => ({ name, type: sql.UniqueIdentifier, value });
const email = (name: string, value: string) => ({ name, type: sql.NVarChar(320), value });

export function ownershipTransferAvailable(): boolean {
  return (process.env.DRVO_OWNERSHIP_TRANSFER_SECRET?.trim().length ?? 0) >= 43 && isEmailDeliveryEnabled();
}

function configuredSecret(): string {
  const secret = process.env.DRVO_OWNERSHIP_TRANSFER_SECRET?.trim() ?? "";
  if (!ownershipTransferAvailable()) {
    throw new ConflictError("نقل الملكية غير متاح حتى يتم إعداد التحقق الآمن بالبريد.");
  }
  return secret;
}

export async function verifyTransferAdminPassword(actorUserId: string, password: string): Promise<void> {
  const result = await query<{ PasswordHash: string }>(
    `SELECT u.PasswordHash FROM TblUser u
      JOIN TblPlatformAdmin a ON a.UserID = u.UserID
      WHERE u.UserID = @actor AND u.Status = N'ACTIVE' AND a.IsActive = 1 AND a.Role = N'SUPER_ADMIN'`,
    [uuid("actor", actorUserId)],
  );
  if (!result.recordset[0] || !(await verifyPassword(password, result.recordset[0].PasswordHash))) {
    throw new ForbiddenError("كلمة مرور مدير المنصة غير صحيحة.");
  }
}

async function readSnapshot(db: DB, p: RequestFields, lock: boolean) {
  const hint = lock ? " WITH (UPDLOCK, HOLDLOCK)" : "";
  const business = (await db.query<{ BusinessID: string; Name: string }>(
    `SELECT BusinessID, Name FROM TblBusiness${hint} WHERE BusinessID = @businessId`,
    [uuid("businessId", p.businessId)],
  )).recordset[0];
  if (!business) throw new NotFoundError("النشاط غير موجود.");

  // Business-scoped external credentials can outlive a user's membership.
  // Fail closed instead of silently breaking a customer's integration or
  // allowing the former owner to retain independent API access.
  const external = await db.query<{ Blocked: number }>(
    `SELECT 1 AS Blocked WHERE EXISTS (
       SELECT 1 FROM dbo.TblIntegration${hint}
       WHERE BusinessID = @businessId AND InboundApiKeyHash IS NOT NULL
         AND Status = N'ACTIVE'
     ) OR EXISTS (
       SELECT 1 FROM dbo.TblIntegrationPairing${hint}
       WHERE BusinessID = @businessId AND UsedAtUtc IS NULL
         AND ExpiresAtUtc > SYSUTCDATETIME()
     )`,
    [uuid("businessId", p.businessId)],
  );
  if (external.recordset.length) {
    throw new ConflictError("يوجد تكامل خارجي نشط أو رمز ربط صالح. راجع صلاحيات التكامل قبل نقل الملكية.");
  }

  const sourceEmail = p.sourceEmail.trim().toLowerCase();
  const destinationEmail = p.destinationEmail.trim().toLowerCase();
  if (sourceEmail === destinationEmail) throw new ValidationError("اختار بريداً مختلفاً عن المالك الحالي.");

  async function findIdentity(address: string) {
    return (await db.query<Identity>(
      `SELECT u.UserID, u.Email, u.Status AS UserStatus,
         m.BusinessMemberID AS MemberID, m.Role, m.Status AS MemberStatus,
         CAST(CASE WHEN EXISTS (SELECT 1 FROM TblPlatformAdmin a WHERE a.UserID = u.UserID AND a.IsActive = 1) THEN 1 ELSE 0 END AS BIT) AS IsPlatformAdmin
       FROM TblUser u${hint}
       LEFT JOIN TblBusinessMember m${hint} ON m.UserID = u.UserID AND m.BusinessID = @businessId
       WHERE u.Email = @email`,
      [uuid("businessId", p.businessId), email("email", address)],
    )).recordset[0];
  }

  const source = await findIdentity(sourceEmail);
  const destination = await findIdentity(destinationEmail);
  if (!source || source.Role !== "OWNER" || source.MemberStatus !== "ACTIVE" || !source.MemberID || source.UserStatus !== "ACTIVE") {
    throw new ConflictError("البريد الحالي ليس مالكاً نشطاً لهذا النشاط.");
  }
  if (!destination || destination.UserStatus !== "ACTIVE") {
    throw new ConflictError("البريد الجديد لازم يكون مسجلاً بحساب نشط.");
  }
  if (source.UserID.toLowerCase() === destination.UserID.toLowerCase() || source.IsPlatformAdmin || destination.IsPlatformAdmin) {
    throw new ValidationError("لا يمكن النقل لنفس الحساب أو من وإلى حسابات إدارة المنصة.");
  }
  const latest = (await db.query<{ AuditEventID: string; MetadataJson: string | null }>(
    `SELECT TOP (1) AuditEventID, MetadataJson FROM TblAuditEvent
      WHERE BusinessID = @businessId AND Action = N'business.ownership.transfer'
      ORDER BY OccurredAtUtc DESC, AuditEventID DESC`,
    [uuid("businessId", p.businessId)],
  )).recordset[0];

  let restoreRole = "OWNER";
  let restoreStatus = "INACTIVE";
  if (p.rollback) {
    // Reverse only the latest normal transfer, never arbitrary historical state.
    const meta = JSON.parse(latest?.MetadataJson ?? "{}") as Record<string, unknown>;
    if (!latest || meta.rollback === true ||
        meta.sourceUserId !== destination.UserID.toLowerCase() ||
        meta.destinationUserId !== source.UserID.toLowerCase() ||
        meta.sourceMemberId !== destination.MemberID?.toLowerCase() ||
        meta.resultDestinationMemberId !== source.MemberID.toLowerCase() ||
        destination.Role !== "OWNER" || destination.MemberStatus !== "INACTIVE") {
      throw new ConflictError("لا يمكن استرجاع آخر نقل: البيانات الحالية لا تطابق سجل العملية.");
    }
    if (meta.previousDestinationMemberId !== null) {
      if (meta.previousDestinationMemberId !== source.MemberID.toLowerCase() ||
          !["OWNER", "ADMIN", "MEMBER"].includes(String(meta.previousDestinationRole)) ||
          !["ACTIVE", "INACTIVE"].includes(String(meta.previousDestinationStatus))) {
        throw new ConflictError("حالة العضوية السابقة غير صالحة للاسترجاع.");
      }
      restoreRole = String(meta.previousDestinationRole);
      restoreStatus = String(meta.previousDestinationStatus);
    }
  }
  return { business, source, destination, restoreRole, restoreStatus, previousTransferId: latest?.AuditEventID.toLowerCase() ?? null };
}

function bindProof(p: RequestFields, snapshot: Awaited<ReturnType<typeof readSnapshot>>, operationId: string, issuedAt: number): TransferProof {
  return {
    operationId: operationId.toLowerCase(), issuedAt,
    businessId: snapshot.business.BusinessID.toLowerCase(),
    actorUserId: p.actorUserId.toLowerCase(), sessionId: p.sessionId.toLowerCase(),
    sourceUserId: snapshot.source.UserID.toLowerCase(), sourceEmail: snapshot.source.Email,
    sourceMemberId: snapshot.source.MemberID!.toLowerCase(),
    destinationUserId: snapshot.destination.UserID.toLowerCase(), destinationEmail: snapshot.destination.Email,
    destinationMemberId: snapshot.destination.MemberID?.toLowerCase() ?? null,
    destinationRole: snapshot.destination.Role, destinationStatus: snapshot.destination.MemberStatus,
    previousTransferId: snapshot.previousTransferId, reason: p.reason.trim(),
    rollback: p.rollback ?? false, restoreRole: snapshot.restoreRole, restoreStatus: snapshot.restoreStatus,
  };
}

export async function requestOwnershipTransfer(p: RequestFields) {
  const secret = configuredSecret();
  const snapshot = await readSnapshot({ query }, p, false);
  const operationId = randomUUID();
  const issuedAt = Date.now();
  const proof = bindProof(p, snapshot, operationId, issuedAt);
  const provider = getEmailProvider();
  const text = (side: "source" | "destination") => [
    p.rollback ? "طلب استرجاع ملكية مساحة عمل في DRVO AutoRespond." : "طلب نقل ملكية مساحة عمل في DRVO AutoRespond.",
    "النشاط: " + snapshot.business.Name,
    "من: " + snapshot.source.Email,
    "إلى: " + snapshot.destination.Email,
    side === "source" ? (snapshot.restoreStatus === "ACTIVE" ? "بموافقتك ستعود إلى صلاحية عضويتك السابقة: " + snapshot.restoreRole : "بموافقتك ستفقد وصولك لهذا النشاط.") : "بموافقتك ستصبح مالكاً لهذا النشاط.",
    "إذا لم توافق على الطلب، لا تشارك الرمز.",
    "رمز موافقة النقل (ليس رمز تسجيل دخول، صالح لمدة 15 دقيقة):",
    transferCode(secret, proof, side),
  ].join("\n");
  for (const side of ["source", "destination"] as const) {
    const delivery = await provider.send({
      to: side === "source" ? snapshot.source.Email : snapshot.destination.Email,
      subject: "DRVO - Workspace ownership transfer approval",
      textBody: text(side),
    });
    if (delivery.status !== "SENT") throw new ConflictError("لم يتم إرسال رمز الموافقة. لم تتغير الملكية.");
  }
  return { operationId, issuedAt, expiresAt: issuedAt + TRANSFER_TTL_MS,
    businessName: snapshot.business.Name, sourceEmail: snapshot.source.Email, destinationEmail: snapshot.destination.Email,
    rollback: p.rollback ?? false, restoreRole: snapshot.restoreRole, restoreStatus: snapshot.restoreStatus };
}

export async function commitOwnershipTransfer(p: CommitFields) {
  const secret = configuredSecret();
  if (!proofIsFresh(p.issuedAt, Date.now())) throw new ConflictError("انتهت صلاحية الطلب. اطلب رموزاً جديدة.");
  return withTransaction(async trx => {
    const snapshot = await readSnapshot(trx, p, true);
    const proof = bindProof(p, snapshot, p.operationId, p.issuedAt);
    if (!proofIsFresh(p.issuedAt, Date.now()) ||
        !matchesTransferCode(transferCode(secret, proof, "source"), p.sourceCode) ||
        !matchesTransferCode(transferCode(secret, proof, "destination"), p.destinationCode)) {
      throw new ConflictError("رموز الموافقة غير صحيحة أو تغيرت بيانات الطلب.");
    }
    const actor = await trx.query<{ UserID: string }>(
      `SELECT a.UserID FROM TblPlatformAdmin a WITH (UPDLOCK, HOLDLOCK)
       JOIN TblUser u ON u.UserID = a.UserID
       JOIN TblSession s ON s.UserID = u.UserID
       WHERE a.UserID = @actor AND a.Role = N'SUPER_ADMIN' AND a.IsActive = 1 AND u.Status = N'ACTIVE'
         AND s.SessionID = @sessionId AND s.RevokedAtUtc IS NULL AND s.ExpiresAtUtc > SYSUTCDATETIME()`,
      [uuid("actor", p.actorUserId), uuid("sessionId", p.sessionId)],
    );
    if (!actor.recordset[0]) throw new ForbiddenError("انتهت صلاحية مدير المنصة.");
    const replay = await trx.query<{ AuditEventID: string }>(
      `SELECT AuditEventID FROM TblAuditEvent WHERE BusinessID = @businessId AND EntityType = N'OwnershipTransfer'
        AND EntityID = @operationId AND Action = N'business.ownership.transfer'`,
      [uuid("businessId", p.businessId), uuid("operationId", p.operationId)],
    );
    if (replay.recordset.length) throw new ConflictError("تم استخدام طلب النقل بالفعل.");
    const inputs = [uuid("businessId", p.businessId), uuid("source", proof.sourceUserId), uuid("destination", proof.destinationUserId),
      { name: "restoreRole", type: sql.NVarChar(32), value: snapshot.restoreRole },
      { name: "restoreStatus", type: sql.NVarChar(32), value: snapshot.restoreStatus }];
    if (snapshot.destination.MemberID) {
      const updated = await trx.execute(
        `UPDATE TblBusinessMember SET Role = N'OWNER', Status = N'ACTIVE'
          WHERE BusinessID = @businessId AND UserID = @destination`, inputs);
      if (updated !== 1) throw new ConflictError("تغيرت عضوية الحساب الجديد.");
    } else {
      const inserted = await trx.execute(
        `INSERT INTO TblBusinessMember (BusinessID, UserID, Role, Status)
          VALUES (@businessId, @destination, N'OWNER', N'ACTIVE')`, inputs);
      if (inserted !== 1) throw new ConflictError("تعذر إنشاء العضوية الجديدة.");
    }
    const resultMember = (await trx.query<{ BusinessMemberID: string }>(
      `SELECT BusinessMemberID FROM TblBusinessMember WHERE BusinessID = @businessId AND UserID = @destination`, inputs)).recordset[0];
    if (!resultMember) throw new ConflictError("تعذر التحقق من العضوية الجديدة.");
    const removed = await trx.execute(
      `UPDATE TblBusinessMember SET Role = @restoreRole, Status = @restoreStatus
        WHERE BusinessID = @businessId AND UserID = @source AND Role = N'OWNER' AND Status = N'ACTIVE'`, inputs);
    if (removed !== 1) throw new ConflictError("تغيرت عضوية المالك الحالي.");
    // Keep sessions and memberships for unrelated workspaces intact.
    if (snapshot.restoreStatus === "INACTIVE") await trx.execute(
      `UPDATE TblSession SET ActiveBusinessID = NULL
        WHERE UserID = @source AND ActiveBusinessID = @businessId`, inputs);
    await writeAuditEvent({
      businessId: p.businessId, actorUserId: p.actorUserId,
      action: "business.ownership.transfer", entityType: "OwnershipTransfer", entityId: p.operationId,
      metadata: { sourceUserId: proof.sourceUserId, destinationUserId: proof.destinationUserId,
        sourceMemberId: proof.sourceMemberId, previousDestinationMemberId: proof.destinationMemberId,
        previousDestinationRole: proof.destinationRole, previousDestinationStatus: proof.destinationStatus,
        reason: p.reason.trim(), approvalMethod: "dual-email", rollback: p.rollback ?? false,
        resultDestinationMemberId: resultMember.BusinessMemberID.toLowerCase(), reversedAuditEventId: p.rollback ? snapshot.previousTransferId : null },
    }, trx);
    return { transferred: true, businessId: proof.businessId, operationId: p.operationId, destinationEmail: proof.destinationEmail };
  });
}
