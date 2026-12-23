import { describe, expect, it, vi } from "vitest";

const pools: { config: Record<string, unknown>; closed: boolean }[] = [];

vi.mock("mssql", () => {
  class ConnectionPool {
    config: Record<string, unknown>;
    closed = false;
    constructor(config: Record<string, unknown>) {
      this.config = config;
      pools.push(this as never);
    }
    async connect() {
      return this;
    }
    async close() {
      this.closed = true;
    }
    request() {
      return new Request();
    }
  }
  class Transaction {
    constructor(public pool: unknown) {}
    async begin() {}
    async commit() {}
    async rollback() {}
  }
  class Request {
    constructor(public parent?: unknown) {}
    input() {
      return this;
    }
    async query() {
      return { recordset: [], rowsAffected: [1] };
    }
  }
  return { default: { ConnectionPool, Transaction, Request } };
});

vi.mock("@/lib/db/pool", () => ({
  getPool: vi.fn(async () => ({ shared: true })),
}));

vi.mock("@/lib/db/config", () => ({
  getDbConfig: () => ({
    server: "db",
    port: 1433,
    database: "app",
    user: "u",
    password: "p",
    options: { encrypt: true, trustServerCertificate: false },
  }),
  toMssqlConfig: (config: Record<string, unknown>) => ({ ...config }),
}));

import { withTransaction } from "@/lib/db/query";

describe("withTransaction requestTimeoutMs", () => {
  it("uses a dedicated pool carrying requestTimeout and closes it after", async () => {
    pools.length = 0;
    const value = await withTransaction(
      async (trx) => trx.execute("DELETE FROM T WHERE BusinessID = @businessId"),
      { requestTimeoutMs: 120_000 },
    );
    expect(value).toBe(1);
    expect(pools).toHaveLength(1);
    expect(pools[0]?.config.requestTimeout).toBe(120_000);
    expect(pools[0]?.closed).toBe(true);
  });

  it("closes the dedicated pool when the work fails (rollback path)", async () => {
    pools.length = 0;
    await expect(
      withTransaction(
        async () => {
          throw new Error("boom");
        },
        { requestTimeoutMs: 120_000 },
      ),
    ).rejects.toThrow("boom");
    expect(pools).toHaveLength(1);
    expect(pools[0]?.closed).toBe(true);
  });

  it("uses the shared pool unchanged when no timeout is requested", async () => {
    pools.length = 0;
    await withTransaction(async (trx) => trx.execute("SELECT 1"));
    expect(pools).toHaveLength(0);
  });
});
