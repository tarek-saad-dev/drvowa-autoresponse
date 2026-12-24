import { describe, expect, it, vi } from "vitest";

vi.mock("@/modules/audit/service", () => ({
  writeAuditEvent: vi.fn(async () => ({})),
}));
vi.mock("@/modules/channels/runtime-client", () => ({
  purgeAccount: vi.fn(async () => ({ existed: true, complete: true, failures: [] })),
}));

import {
  WORKSPACE_DELETE_CHUNK_ROWS,
  WORKSPACE_DELETE_REQUEST_TIMEOUT_MS,
  WORKSPACE_DELETE_SPECS,
  deleteWorkspacePermanently,
} from "@/modules/platform-admin/delete-workspace";

const BUSINESS_ID = "11111111-1111-1111-1111-111111111111";
const OWNER_ID = "22222222-2222-2222-2222-222222222222";

function fakeDeps(options?: { ownerOtherMemberships?: number; purgeFails?: boolean; purgePartial?: boolean; purgeMissing?: boolean; chunkedMessageRows?: number[]; failOnTable?: string }) {
  const statements: string[] = [];
  const runQuery = vi.fn(async (text: string) => {
    if (text.includes("FROM TblBusiness WHERE")) {
      return { recordset: [{ BusinessID: BUSINESS_ID, Name: "Cut Salon", Slug: "cut-salon", Status: "ACTIVE" }] };
    }
    if (text.includes("ExternalAccountKey FROM TblChannelConnection")) {
      return { recordset: [{ ExternalAccountKey: "cut-salon-key" }] };
    }
    if (text.includes("TblBusinessMember m")) {
      return {
        recordset: [
          {
            UserID: OWNER_ID,
            Email: "owner@example.com",
            OtherMemberships: options?.ownerOtherMemberships ?? 0,
            IsPlatformAdmin: 0,
            DiscountCodes: 0,
            ExternalRefs: 0,
          },
        ],
      };
    }
    return { recordset: [] };
  });
  const transactionOptions: unknown[] = [];
  const chunkQueue = [...(options?.chunkedMessageRows ?? [])];
  const runTransaction = vi.fn(
    async (fn: (trx: unknown) => Promise<unknown>, opts?: unknown) => {
      transactionOptions.push(opts);
      const trx = {
        query: vi.fn(async () => ({ recordset: [{ Slug: "cut-salon" }] })),
        execute: vi.fn(async (text: string) => {
          statements.push(text);
          if (options?.failOnTable && text.includes(`FROM ${options.failOnTable} `)) {
            throw new Error("Failed to cancel request in 5000ms");
          }
          if (text.includes("FROM TblMessage ") && chunkQueue.length > 0) {
            return chunkQueue.shift() as number;
          }
          return 1;
        }),
      };
      return fn(trx);
    },
  );
  const purge = vi.fn(async () => {
    if (options?.purgeFails) throw new Error("runtime down");
    if (options?.purgePartial)
      return { existed: true, complete: false, failures: ["credentials-v7: EPERM"] };
    if (options?.purgeMissing) return { existed: false, complete: true, failures: [] };
    return { existed: true, complete: true, failures: [] };
  });
  return { deps: { runQuery, runTransaction, purge } as never, statements, purge, transactionOptions };
}

describe("deleteWorkspacePermanently", () => {
  it("deletes M1 conversation memory before its FK parents", () => {
    const tables = WORKSPACE_DELETE_SPECS.map((s) => s.table);
    const memory = tables.indexOf("TblConversationMemory");
    expect(memory).toBeGreaterThanOrEqual(0);
    expect(memory).toBeLessThan(tables.indexOf("TblConversation"));
    expect(
      WORKSPACE_DELETE_SPECS[memory].where,
    ).toBe("BusinessID = @businessId");
  });

  it("deletes M4 customer facts before their FK parents, unlinking self-FK first", async () => {
    const tables = WORKSPACE_DELETE_SPECS.map((s) => s.table);
    for (const table of ["TblCustomerFact", "TblCustomerFactExtractionState"]) {
      const index = tables.indexOf(table);
      expect(index, table).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(tables.indexOf("TblConversation"));
      expect(index).toBeLessThan(tables.indexOf("TblContact"));
      expect(WORKSPACE_DELETE_SPECS[index].where).toBe("BusinessID = @businessId");
    }
    const { deps, statements } = fakeDeps();
    await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    );
    const unlink = statements.findIndex((s) =>
      s.includes("UPDATE dbo.TblCustomerFact SET SupersededByID = NULL"));
    const factDelete = statements.findIndex((s) =>
      s.includes("DELETE TOP") && s.includes("FROM TblCustomerFact "));
    expect(unlink).toBeGreaterThanOrEqual(0);
    expect(factDelete).toBeGreaterThan(unlink);
  });

  it("rejects a mismatched slug confirmation before touching runtime or DB", async () => {
    const { deps, purge, statements } = fakeDeps();
    await expect(
      deleteWorkspacePermanently(
        { businessId: BUSINESS_ID, confirmSlug: "wrong-slug", actorUserId: "admin" },
        deps,
      ),
    ).rejects.toThrow(/غير مطابق/);
    expect(purge).not.toHaveBeenCalled();
    expect(statements).toHaveLength(0);
  });

  it("aborts with nothing deleted when runtime purge errors and force is off", async () => {
    const { deps, statements } = fakeDeps({ purgeFails: true });
    await expect(
      deleteWorkspacePermanently(
        { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
        deps,
      ),
    ).rejects.toThrow(/توقف الحذف/);
    expect(statements).toHaveLength(0);
  });

  it("deletes in FK-safe spec order, then business, then sole owner", async () => {
    const { deps, statements } = fakeDeps();
    const result = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    );
    const deletes = statements.filter(
      (s) =>
        s.startsWith("DELETE")
        || (s.startsWith("IF OBJECT_ID") && s.includes("DELETE TOP")),
    );
    const specTables = WORKSPACE_DELETE_SPECS.map((s) =>
      s.optional
        ? `IF OBJECT_ID(N'dbo.${s.table}', N'U') IS NOT NULL\n               DELETE TOP (${WORKSPACE_DELETE_CHUNK_ROWS}) FROM ${s.table} `
        : `DELETE TOP (${WORKSPACE_DELETE_CHUNK_ROWS}) FROM ${s.table} `,
    );
    expect(deletes.slice(0, specTables.length).map((d) => d.split("WHERE")[0])).toEqual(specTables);
    expect(deletes[specTables.length]).toContain("DELETE FROM TblBusiness ");
    expect(deletes).toContain("DELETE FROM TblUser WHERE UserID = @userId");
    expect(result.ownersDeleted).toEqual([OWNER_ID]);
    expect(result.runtime.purged).toBe(1);
    expect(result.runtime.failures).toHaveLength(0);
  });

  it("keeps an owner who has another workspace", async () => {
    const { deps, statements } = fakeDeps({ ownerOtherMemberships: 1 });
    const result = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    );
    expect(result.ownersDeleted).toHaveLength(0);
    expect(result.ownersKept[0]?.reason).toMatch(/أخرى/);
    expect(statements.some((s) => s.startsWith("DELETE FROM TblUser"))).toBe(false);
  });

  it("aborts with nothing deleted when purge is partial (207) and force is off", async () => {
    const { deps, statements } = fakeDeps({ purgePartial: true });
    await expect(
      deleteWorkspacePermanently(
        { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
        deps,
      ),
    ).rejects.toThrow(/توقف الحذف/);
    expect(statements).toHaveLength(0);
  });

  it("passes when the runtime account does not exist (idempotent purge)", async () => {
    const { deps } = fakeDeps({ purgeMissing: true });
    const result = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    );
    expect(result.runtime.purged).toBe(1);
    expect(result.runtime.failures).toHaveLength(0);
  });

  it("force mode proceeds past partial purge and reports failures", async () => {
    const { deps } = fakeDeps({ purgePartial: true });
    const result = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin", force: true },
      deps,
    );
    expect(result.runtime.forced).toBe(true);
    expect(result.runtime.purged).toBe(0);
    expect(result.runtime.failures).toEqual([
      { accountKey: "cut-salon-key", error: "credentials-v7: EPERM" },
    ]);
    expect(result.totalDeletedRows).toBeGreaterThan(0);
  });

  it("runs the deletion transaction with the generous request timeout", async () => {
    const { deps, transactionOptions } = fakeDeps();
    await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    );
    expect(transactionOptions).toEqual([
      { requestTimeoutMs: WORKSPACE_DELETE_REQUEST_TIMEOUT_MS },
    ]);
    expect(WORKSPACE_DELETE_REQUEST_TIMEOUT_MS).toBe(120_000);
  });

  it("chunks huge tables inside the transaction and sums row counts", async () => {
    const { deps, statements } = fakeDeps({
      chunkedMessageRows: [WORKSPACE_DELETE_CHUNK_ROWS, WORKSPACE_DELETE_CHUNK_ROWS, 7],
    });
    const result = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    );
    const messageDeletes = statements.filter((s) => s.includes("FROM TblMessage "));
    expect(messageDeletes).toHaveLength(3);
    expect(result.deletedRows.TblMessage).toBe(WORKSPACE_DELETE_CHUNK_ROWS * 2 + 7);
  });

  it("surfaces an Arabic error, not the raw tedious message, when a delete step fails", async () => {
    const { deps } = fakeDeps({ failOnTable: "TblMessage" });
    const error = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin" },
      deps,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/لم يُحذف شيء/);
    expect((error as Error).message).not.toMatch(/Failed to cancel/);
  });

  it("force mode proceeds past runtime failure and reports it", async () => {
    const { deps } = fakeDeps({ purgeFails: true });
    const result = await deleteWorkspacePermanently(
      { businessId: BUSINESS_ID, confirmSlug: "cut-salon", actorUserId: "admin", force: true },
      deps,
    );
    expect(result.runtime.forced).toBe(true);
    expect(result.runtime.failures).toHaveLength(1);
    expect(result.totalDeletedRows).toBeGreaterThan(0);
  });
});

describe("delete workspace UI confirmation", () => {
  it("uses an in-panel confirmation, never native window.confirm", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      new URL("../../src/components/admin/delete-workspace-action.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain("window.confirm");
    expect(source).toContain("تأكيد الحذف النهائي");
  });
});
