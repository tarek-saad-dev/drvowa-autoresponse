import { describe, expect, it } from "vitest";
import { matchesTransferCode, proofIsFresh, transferCode, TRANSFER_TTL_MS, type TransferProof } from "@/modules/platform-admin/ownership-transfer-proof";

const proof: TransferProof = {
  operationId: "operation", issuedAt: 1000, businessId: "business", actorUserId: "actor", sessionId: "session",
  sourceUserId: "old", sourceEmail: "old@example.com", sourceMemberId: "old-member",
  destinationUserId: "new", destinationEmail: "new@example.com", destinationMemberId: null,
  destinationRole: null, destinationStatus: null, previousTransferId: null, reason: "customer request",
};
const secret = "test-only-" + "x".repeat(43);
describe("ownership transfer approval", () => {
  it("binds independent codes to each consenting party", () => {
    const source = transferCode(secret, proof, "source");
    const target = transferCode(secret, proof, "destination");
    expect(source).toHaveLength(43);
    expect(source).not.toBe(target);
    expect(matchesTransferCode(source, source)).toBe(true);
    expect(matchesTransferCode(source, target)).toBe(false);
    expect(matchesTransferCode(source, "")).toBe(false);
  });
  it("invalidates codes when the workspace, identity, actor, request or membership changes", () => {
    const original = transferCode(secret, proof, "source");
    for (const patch of [
      { businessId: "other" }, { sourceEmail: "different@example.com" }, { sourceUserId: "other" },
      { destinationEmail: "different@example.com" }, { destinationUserId: "other" },
      { destinationMemberId: "new-member" }, { destinationRole: "OWNER" }, { destinationStatus: "ACTIVE" },
      { operationId: "other" }, { issuedAt: 2000 }, { actorUserId: "other" },
      { sessionId: "other" }, { previousTransferId: "previous" }, { reason: "different" },
    ]) expect(transferCode(secret, { ...proof, ...patch }, "source")).not.toBe(original);
  });
  it("expires at 15 minutes and rejects future timestamps", () => {
    expect(proofIsFresh(1000, 1000)).toBe(true);
    expect(proofIsFresh(1000, 1000 + TRANSFER_TTL_MS - 1)).toBe(true);
    expect(proofIsFresh(1000, 1000 + TRANSFER_TTL_MS)).toBe(false);
    expect(proofIsFresh(1001, 1000)).toBe(false);
  });
});
