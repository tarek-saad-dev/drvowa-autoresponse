import sql, {
  type IResult,
  type ISqlTypeFactory,
  type ISqlTypeWithLength,
  type ISqlTypeWithNoParams,
  type ISqlTypeWithPrecisionScale,
  type ISqlTypeWithScale,
  type ISqlTypeWithTvpType,
} from "mssql";

import { getPool } from "./pool";
import { getDbConfig, toMssqlConfig } from "./config";
import { DbError, toDbError } from "./errors";

export type SqlType =
  | ISqlTypeFactory
  | ISqlTypeWithNoParams
  | ISqlTypeWithLength
  | ISqlTypeWithScale
  | ISqlTypeWithPrecisionScale
  | ISqlTypeWithTvpType;

export type QueryInput = {
  name: string;
  type: SqlType;
  value: unknown;
};

/**
 * Runs a parameterized query against the shared pool.
 */
export async function query<T = Record<string, unknown>>(
  text: string,
  inputs: QueryInput[] = [],
): Promise<IResult<T>> {
  try {
    const pool = await getPool();
    const request = pool.request();

    for (const input of inputs) {
      request.input(input.name, input.type as never, input.value);
    }

    return await request.query<T>(text);
  } catch (error) {
    throw toDbError(error, "Database query failed");
  }
}

/**
 * Runs a parameterized batch (multiple statements) against the shared pool.
 */
export async function batch(
  text: string,
  inputs: QueryInput[] = [],
): Promise<IResult<unknown>> {
  try {
    const pool = await getPool();
    const request = pool.request();

    for (const input of inputs) {
      request.input(input.name, input.type as never, input.value);
    }

    return await request.batch(text);
  } catch (error) {
    throw toDbError(error, "Database batch failed");
  }
}

/**
 * Runs a parameterized statement and returns total rowsAffected.
 */
export async function execute(
  text: string,
  inputs: QueryInput[] = [],
): Promise<number> {
  const result = await query(text, inputs);
  return result.rowsAffected.reduce((sum, n) => sum + n, 0);
}

export type TransactionClient = {
  query: <T = Record<string, unknown>>(
    text: string,
    inputs?: QueryInput[],
  ) => Promise<IResult<T>>;
  execute: (text: string, inputs?: QueryInput[]) => Promise<number>;
};

export type TransactionOptions = {
  /**
   * Per-transaction request timeout in milliseconds.
   *
   * mssql/tedious note: setting `timeout` on an mssql Request does NOT
   * reach tedious (the wrapper creates its own tedious Request), so the
   * only supported way to raise the timeout for one unit of work is a
   * dedicated pool whose config carries `requestTimeout`. When omitted,
   * the shared pool and its default (15s) are used unchanged.
   */
  requestTimeoutMs?: number;
};

/**
 * Runs work inside a SQL Server transaction.
 * Nested query/execute helpers are bound to the same transaction.
 */
export async function withTransaction<T>(
  fn: (trx: TransactionClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const dedicatedPool =
    options.requestTimeoutMs !== undefined
      ? new sql.ConnectionPool({
          ...toMssqlConfig(getDbConfig()),
          requestTimeout: options.requestTimeoutMs,
          pool: { min: 0, max: 1, idleTimeoutMillis: 1000 },
        })
      : null;
  let pool;
  try {
    pool = dedicatedPool ? await dedicatedPool.connect() : await getPool();
  } catch (error) {
    if (dedicatedPool) await dedicatedPool.close().catch(() => undefined);
    throw toDbError(error, "Failed to connect to the database");
  }
  const transaction = new sql.Transaction(pool);

  try {
    await transaction.begin();
  } catch (error) {
    if (dedicatedPool) await dedicatedPool.close().catch(() => undefined);
    throw toDbError(error, "Failed to begin database transaction");
  }

  const trxQuery = async <TRow = Record<string, unknown>>(
    text: string,
    inputs: QueryInput[] = [],
  ): Promise<IResult<TRow>> => {
    try {
      const request = new sql.Request(transaction);
      for (const input of inputs) {
        request.input(input.name, input.type as never, input.value);
      }
      return await request.query<TRow>(text);
    } catch (error) {
      throw toDbError(error, "Database query failed");
    }
  };

  const trx: TransactionClient = {
    query: trxQuery,
    execute: async (text, inputs = []) => {
      const result = await trxQuery(text, inputs);
      return result.rowsAffected.reduce((sum, n) => sum + n, 0);
    },
  };

  try {
    const value = await fn(trx);
    await transaction.commit();
    return value;
  } catch (error) {
    try {
      await transaction.rollback();
    } catch {
      // Ignore rollback failures; surface the original error.
    }
    if (error instanceof DbError) {
      throw error;
    }
    // Preserve domain errors thrown by business logic inside the transaction
    // (e.g. plan entitlement / not-found). Only wrap SQL driver failures.
    if (error instanceof Error && !isMssqlDriverError(error)) {
      throw error;
    }
    throw toDbError(error, "Database transaction failed");
  } finally {
    if (dedicatedPool) {
      await dedicatedPool.close().catch(() => undefined);
    }
  }
}

/** mssql RequestError / ConnectionError typically expose a numeric `number`. */
function isMssqlDriverError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const e = error as { number?: unknown; name?: unknown; cause?: unknown };
  if (typeof e.number === "number") {
    return true;
  }
  if (e.name === "RequestError" || e.name === "ConnectionError") {
    return true;
  }
  if (e.cause) {
    return isMssqlDriverError(e.cause);
  }
  return false;
}

export { sql };
