import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({
  query: mocks.query,
  sql: {
    UniqueIdentifier: "UUID",
    Int: "INT",
    NVarChar: (n: number) => "NVARCHAR(" + n + ")",
  },
}));
vi.mock("@/modules/channels/runtime-client", () => ({
  getAccountStatus: vi.fn(),
  sendAccountMessage: vi.fn(),
  WhatsAppRuntimeError: class extends Error {
    code = "RUNTIME_ERROR";
  },
}));

import {
  channelIdFromReference,
  deliverNextDisconnectAlert,
  planDisconnectAlertNotifications,
} from "@/modules/reliability/whatsapp-disconnect-alert-service";

const BIZ = "11111111-1111-1111-1111-111111111111";
const INC = "22222222-2222-2222-2222-222222222222";
const CHAN = "33333333-3333-3333-3333-333333333333";
const NOW = new Date("2026-12-23T12:00:00.000Z");

function incidentRow(over: Record<string, unknown> = {}) {
  return {
    IncidentID: INC,
    BusinessID: BIZ,
    BusinessName: "CUT Salon",
    IncidentKind: "WHATSAPP_DISCONNECTED",
    ReferenceKey: `wa-disc:${CHAN}:2026-12-23T10:00:00.000Z`,
    DetailCode: "LOGGED_OUT",
    Status: "OPEN",
    DetectedAtUtc: NOW,
    ResolvedAtUtc: null,
    ActiveChannelCount: 1,
    LastInitialSentAtUtc: null,
    ...over,
  };
}

describe("planDisconnectAlertNotifications", () => {
  beforeEach(() => vi.clearAllMocks());

  it("plans INITIAL for customer (email+in-app) and admin (email+in-app)", async () => {
    const inserts: string[] = [];
    mocks.query.mockImplementation(async (sqlText: string) => {
      if (sqlText.includes("FROM dbo.TblReliabilityIncident i")) {
        return { recordset: [incidentRow()] };
      }
      if (sqlText.includes("FROM dbo.TblWhatsAppDisconnectAlertNotification\n        WHERE IncidentID IN")) {
        return { recordset: [] };
      }
      if (sqlText.includes("INSERT INTO dbo.TblWhatsAppDisconnectAlertNotification")) {
        inserts.push(sqlText);
        return { recordset: [{ NotificationID: INC }] };
      }
      return { recordset: [] };
    });
    const result = await planDisconnectAlertNotifications(NOW);
    expect(result).toEqual({ planned: 2, suppressed: 0, unavailable: false });
    expect(inserts).toHaveLength(2);
    // Single-channel business: no WhatsApp row (the session itself is down).
    expect(inserts.join(" ")).not.toContain("WHATSAPP");
    expect(inserts.join(" ")).toContain("IN_APP");
    expect(inserts.join(" ")).toContain("EMAIL");
  });

  it("adds a WhatsApp row only when a second active channel exists", async () => {
    const inserts: string[] = [];
    mocks.query.mockImplementation(async (sqlText: string) => {
      if (sqlText.includes("FROM dbo.TblReliabilityIncident i")) {
        return { recordset: [incidentRow({ ActiveChannelCount: 2 })] };
      }
      if (sqlText.includes("INSERT INTO")) {
        inserts.push(sqlText);
        return { recordset: [{ NotificationID: INC }] };
      }
      return { recordset: [] };
    });
    await planDisconnectAlertNotifications(NOW);
    expect(inserts[0]).toContain("WHATSAPP");
    expect(inserts[1]).not.toContain("WHATSAPP");
  });

  it("dedupe: recorded INITIAL is not planned again before 1h", async () => {
    mocks.query.mockImplementation(async (sqlText: string) => {
      if (sqlText.includes("FROM dbo.TblReliabilityIncident i")) {
        return { recordset: [incidentRow()] };
      }
      if (sqlText.includes("WHERE IncidentID IN")) {
        return {
          recordset: [
            { IncidentID: INC, Audience: "CUSTOMER", Channel: "EMAIL", Stage: "INITIAL", Status: "SENT" },
            { IncidentID: INC, Audience: "ADMIN", Channel: "EMAIL", Stage: "INITIAL", Status: "SENT" },
          ],
        };
      }
      return { recordset: [] };
    });
    const result = await planDisconnectAlertNotifications(
      new Date(NOW.getTime() + 30 * 60_000),
    );
    expect(result.planned).toBe(0);
    expect(
      mocks.query.mock.calls.some((c) => String(c[0]).includes("INSERT INTO")),
    ).toBe(false);
  });

  it("cooldown records a suppressed INITIAL as SKIPPED instead of paging", async () => {
    const inserts: string[] = [];
    mocks.query.mockImplementation(async (sqlText: string) => {
      if (sqlText.includes("FROM dbo.TblReliabilityIncident i")) {
        return {
          recordset: [
            incidentRow({
              DetailCode: "DISCONNECTED_SUSTAINED",
              LastInitialSentAtUtc: new Date(NOW.getTime() - 5 * 60_000),
            }),
          ],
        };
      }
      if (sqlText.includes("INSERT INTO")) {
        inserts.push(sqlText);
        return { recordset: [{ NotificationID: INC }] };
      }
      return { recordset: [] };
    });
    const result = await planDisconnectAlertNotifications(NOW);
    expect(result.suppressed).toBe(2);
    expect(result.planned).toBe(0);
    expect(inserts.join(" ")).toContain("SKIPPED");
    expect(inserts.join(" ")).toContain("COOLDOWN");
  });

  it("fails open when migration 122 is not applied yet", async () => {
    mocks.query.mockRejectedValue(new Error("Invalid object name"));
    const result = await planDisconnectAlertNotifications(NOW);
    expect(result).toEqual({ planned: 0, suppressed: 0, unavailable: true });
  });
});

describe("deliverNextDisconnectAlert", () => {
  beforeEach(() => vi.clearAllMocks());

  function claimMock(job: Record<string, unknown>, incidentStatus = "OPEN") {
    mocks.query.mockImplementation(async (sqlText: string) => {
      if (sqlText.includes("UPDATE due")) {
        return {
          recordset: [
            {
              NotificationID: INC,
              BusinessID: BIZ,
              IncidentID: INC,
              Audience: "CUSTOMER",
              Channel: "EMAIL",
              Stage: "INITIAL",
              Attempts: 1,
              ...job,
            },
          ],
        };
      }
      if (sqlText.includes("FROM dbo.TblReliabilityIncident i")) {
        return {
          recordset: [
            {
              IncidentKind: "WHATSAPP_DISCONNECTED",
              ReferenceKey: `wa-disc:${CHAN}:2026-12-23T10:00:00.000Z`,
              DetailCode: "LOGGED_OUT",
              Status: incidentStatus,
              DetectedAtUtc: NOW,
              BusinessName: "CUT Salon",
            },
          ],
        };
      }
      if (sqlText.includes("TblBusinessMember")) {
        return { recordset: [{ Email: "owner@example.com" }] };
      }
      if (sqlText.includes("TblPlatformAdmin")) {
        return { recordset: [{ Email: "admin@example.com" }] };
      }
      return { recordset: [] };
    });
  }

  function finalizedStatus(): string | undefined {
    const call = mocks.query.mock.calls.find((c) =>
      String(c[0]).includes("SET Status = @status"),
    );
    const params = (call?.[1] ?? []) as { name: string; value: unknown }[];
    return params.find((p) => p.name === "status")?.value as string | undefined;
  }

  it("emails the owner with Arabic fix-step copy and records SENT", async () => {
    claimMock({});
    const send = vi.fn().mockResolvedValue({ status: "SENT" });
    const result = await deliverNextDisconnectAlert({
      emailEnabled: true,
      emailProvider: { name: "fake", send },
    });
    expect(result).toBe("SENT");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@example.com",
        subject: expect.stringContaining("CUT Salon"),
        textBody: expect.stringContaining("خطوة الإصلاح"),
      }),
    );
    expect(finalizedStatus()).toBe("SENT");
  });

  it("skips email (fail-open) when no email provider is configured", async () => {
    claimMock({});
    const result = await deliverNextDisconnectAlert({ emailEnabled: false });
    expect(result).toBe("SKIPPED");
    expect(finalizedStatus()).toBe("SKIPPED");
  });

  it("never pages a disconnect that already recovered while queued", async () => {
    claimMock({}, "RESOLVED");
    const send = vi.fn();
    const result = await deliverNextDisconnectAlert({
      emailEnabled: true,
      emailProvider: { name: "fake", send },
    });
    expect(result).toBe("SKIPPED");
    expect(send).not.toHaveBeenCalled();
  });

  it("retries transient email failure with backoff, then fails bounded", async () => {
    claimMock({ Attempts: 1 });
    const send = vi.fn().mockRejectedValue(new Error("smtp down"));
    const result = await deliverNextDisconnectAlert({
      emailEnabled: true,
      emailProvider: { name: "fake", send },
    });
    expect(result).toBe("RETRY");
    expect(finalizedStatus()).toBe("PENDING");

    vi.clearAllMocks();
    claimMock({ Attempts: 4 });
    const result2 = await deliverNextDisconnectAlert({
      emailEnabled: true,
      emailProvider: { name: "fake", send },
    });
    expect(result2).toBe("FAILED");
    expect(finalizedStatus()).toBe("FAILED");
  });

  it("admin audience resolves platform-admin recipients", async () => {
    claimMock({ Audience: "ADMIN" });
    const send = vi.fn().mockResolvedValue({ status: "SENT" });
    const result = await deliverNextDisconnectAlert({
      emailEnabled: true,
      emailProvider: { name: "fake", send },
    });
    expect(result).toBe("SENT");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "admin@example.com" }),
    );
  });

  it("fails open when the ledger table is absent", async () => {
    mocks.query.mockRejectedValue(new Error("Invalid object name"));
    expect(await deliverNextDisconnectAlert()).toBe("UNAVAILABLE");
  });

  it("channelIdFromReference parses both reference shapes", () => {
    expect(channelIdFromReference(`wa-disc:${CHAN}:2026-12-23T10:00:00.000Z`)).toBe(CHAN);
    expect(channelIdFromReference(`wa:${CHAN}:SOCKET_REVIEW:2026-12-23T10:00:00.000Z`)).toBe(CHAN);
    expect(channelIdFromReference("primary")).toBeNull();
  });
});
