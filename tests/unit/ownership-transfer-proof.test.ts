import { describe, expect, it } from "vitest";
import { matchesSnapshotVersion, proofIsFresh, transferSnapshotVersion, TRANSFER_TTL_MS, type TransferProof } from "@/modules/platform-admin/ownership-transfer-proof";

const proof: TransferProof = {
  operationId: "operation", issuedAt: 1000, businessId: "business", actorUserId: "actor", sessionId: "session",
  sourceUserId: "old", sourceEmail: "old@example.com", sourceMemberId: "old-member",
  destinationUserId: "new", destinationEmail: "new@example.com", destinationMemberId: null,
  destinationRole: null, destinationStatus: null, previousTransferId: null, reason: "customer request",
};
describe("ownership transfer preview fingerprint", () => {
  it("matches a stable snapshot without requiring an external secret", () => {
    const version = transferSnapshotVersion(proof);
    expect(version).toHaveLength(43);
    expect(matchesSnapshotVersion(version, transferSnapshotVersion(proof))).toBe(true);
    expect(matchesSnapshotVersion(version, "")).toBe(false);
  });
  it("invalidates previews when the workspace, identity, actor, request or membership changes", () => {
    const original = transferSnapshotVersion(proof);
    for (const patch of [
      { businessId: "other" }, { sourceEmail: "different@example.com" }, { sourceUserId: "other" },
      { destinationEmail: "different@example.com" }, { destinationUserId: "other" },
      { destinationMemberId: "new-member" }, { destinationRole: "OWNER" }, { destinationStatus: "ACTIVE" },
      { operationId: "other" }, { issuedAt: 2000 }, { actorUserId: "other" },
      { sessionId: "other" }, { previousTransferId: "previous" }, { reason: "different" }, { rollback: true }, { restoreRole: "MEMBER" }, { restoreStatus: "ACTIVE" },
    ]) expect(transferSnapshotVersion({ ...proof, ...patch })).not.toBe(original);
  });
  it("expires at 15 minutes and rejects future timestamps", () => {
    expect(proofIsFresh(1000, 1000)).toBe(true);
    expect(proofIsFresh(1000, 1000 + TRANSFER_TTL_MS - 1)).toBe(true);
    expect(proofIsFresh(1000, 1000 + TRANSFER_TTL_MS)).toBe(false);
    expect(proofIsFresh(1001, 1000)).toBe(false);
  });
});
