import { sql, query, withTransaction, type TransactionClient } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/tenancy/errors";
import { writeAuditEvent } from "@/modules/audit/service";
import { hashPassword } from "@/modules/auth/password";

/**
 * Admin-set password for a workspace owner (platform SUPER_ADMIN only,
 * enforced by the API route). Hashes with the exact signup mechanism
 * (bcrypt cost 12 via hashPassword), revokes every live session and
 * unused password-reset token for that user, and writes an audit event
 * that never contains the password or its hash. All database changes
 * happen in one transaction.
 */

export type SetOwnerPasswordDeps = {
  findOwner?: (businessId: string) => Promise<{ userId: string; email: string } | null>;
  hash?: (password: string) => Promise<string>;
  runTransaction?: typeof withTransaction;
  audit?: typeof writeAuditEvent;
};

async function findOwner(businessId: string) {
  const result = await query<{ UserID: string; Email: string }>(
    `SELECT TOP 1 u.UserID, u.Email
     FROM TblBusinessMember m
     JOIN TblUser u ON u.UserID = m.UserID
     WHERE m.BusinessID = @businessId AND m.Role = N'OWNER' AND m.Status = N'ACTIVE'
       AND u.Status = N'ACTIVE'
     ORDER BY m.CreatedAtUtc`,
    [{ name: "businessId", type: sql.UniqueIdentifier, value: businessId }],
  );
  const row = result.recordset[0];
  return row ? { userId: String(row.UserID), email: row.Email } : null;
}

export async function setWorkspaceOwnerPassword(
  params: {
    businessId: string;
    actorUserId: string;
    password: string;
    confirmPassword: string;
    reason: string;
  },
  deps: SetOwnerPasswordDeps = {},
): Promise<{ ownerEmail: string; sessionsRevoked: number }> {
  // Same strength rule as signup (min 8) and reset-complete (max 200).
  if (params.password.length < 8 || params.password.length > 200) {
    throw new ValidationError("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  }
  if (params.password !== params.confirmPassword) {
    throw new ValidationError("كلمتا المرور غير متطابقتين");
  }
  const reason = params.reason.trim();
  if (!reason) throw new ValidationError("سبب الإجراء مطلوب");

  const owner = await (deps.findOwner ?? findOwner)(params.businessId);
  if (!owner) throw new NotFoundError("لا يوجد مالك نشط لهذه المساحة");

  const passwordHash = await (deps.hash ?? hashPassword)(params.password);
  const now = new Date();
  const runTransaction = deps.runTransaction ?? withTransaction;
  const audit = deps.audit ?? writeAuditEvent;

  const sessionsRevoked = await runTransaction(async (trx: TransactionClient) => {
    const userInput = [{ name: "userId", type: sql.UniqueIdentifier, value: owner.userId }];
    const updated = await trx.execute(
      `UPDATE TblUser SET PasswordHash = @passwordHash, UpdatedAtUtc = @now
       WHERE UserID = @userId AND Status = N'ACTIVE'`,
      [
        { name: "passwordHash", type: sql.NVarChar(255), value: passwordHash },
        { name: "now", type: sql.DateTime2, value: now },
        ...userInput,
      ],
    );
    if (updated === 0) throw new NotFoundError("المستخدم غير موجود أو غير نشط");

    const revoked = await trx.execute(
      `UPDATE TblSession SET RevokedAtUtc = @now
       WHERE UserID = @userId AND RevokedAtUtc IS NULL`,
      [{ name: "now", type: sql.DateTime2, value: now }, ...userInput],
    );
    await trx.execute(
      `UPDATE TblPasswordResetToken SET UsedAtUtc = @now
       WHERE UserID = @userId AND UsedAtUtc IS NULL`,
      [{ name: "now", type: sql.DateTime2, value: now }, ...userInput],
    );

    await audit(
      {
        businessId: params.businessId,
        actorUserId: params.actorUserId,
        action: "workspace.owner_password_set_by_admin",
        entityType: "user",
        entityId: owner.userId,
        // Reason and counts only — never the password or its hash.
        metadata: { reason, sessionsRevoked: revoked },
      },
      trx,
    );
    return revoked;
  });

  return { ownerEmail: owner.email, sessionsRevoked };
}
