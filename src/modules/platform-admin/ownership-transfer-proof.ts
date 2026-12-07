import { createHmac, timingSafeEqual } from "node:crypto";

export const TRANSFER_TTL_MS = 15 * 60 * 1000;

export type TransferProof = {
  operationId: string;
  issuedAt: number;
  businessId: string;
  actorUserId: string;
  sessionId: string;
  sourceUserId: string;
  sourceEmail: string;
  sourceMemberId: string;
  destinationUserId: string;
  destinationEmail: string;
  destinationMemberId: string | null;
  destinationRole: string | null;
  destinationStatus: string | null;
  previousTransferId: string | null;
  reason: string;
  rollback?: boolean;
  restoreRole?: string;
  restoreStatus?: string;
};

export function transferCode(secret: string, proof: TransferProof, side: "source" | "destination"): string {
  // Explicit field order, domain separation and independent recipient codes.
  return createHmac("sha256", secret).update(JSON.stringify([
    "workspace-ownership-transfer-v1", side, proof.operationId, proof.issuedAt,
    proof.businessId, proof.actorUserId, proof.sessionId, proof.sourceUserId,
    proof.sourceEmail, proof.sourceMemberId, proof.destinationUserId,
    proof.destinationEmail, proof.destinationMemberId, proof.destinationRole,
    proof.destinationStatus, proof.previousTransferId, proof.reason,
    proof.rollback ?? false, proof.restoreRole ?? "OWNER", proof.restoreStatus ?? "INACTIVE",
  ])).digest("base64url");
}

export function proofIsFresh(issuedAt: number, now: number): boolean {
  return Number.isSafeInteger(issuedAt) && issuedAt <= now && now - issuedAt < TRANSFER_TTL_MS;
}

export function matchesTransferCode(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual.trim(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
