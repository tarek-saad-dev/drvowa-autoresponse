import { query, sql } from "@/lib/db";
import {
  getEmailProvider,
  isEmailDeliveryEnabled,
  type EmailProvider,
} from "@/modules/auth/email-provider";
import {
  getAccountStatus,
  sendAccountMessage,
  WhatsAppRuntimeError,
} from "@/modules/channels/runtime-client";
import {
  ALERTABLE_INCIDENT_KINDS,
  disconnectAlertCopy,
  nextDueNotification,
  type AlertStage,
} from "./whatsapp-disconnect-alert-policy";

/**
 * Durable paging for WhatsApp disconnect / open runtime incidents.
 *
 * Flow: scanWhatsAppIncidentAlerts records incidents in
 * TblReliabilityIncident → planDisconnectAlertNotifications (this file,
 * run on the existing 60s audit tick) decides due stages via the pure
 * policy and inserts ledger rows in
 * TblWhatsAppDisconnectAlertNotification (migration 122) →
 * deliverNextDisconnectAlert (existing 5s notification tick) claims and
 * sends one row at a time.
 *
 * Channels, honestly: the disconnected session itself can never carry its
 * own alert, and another tenant's number must never be used. So the
 * customer owner is paged by email + in-app, plus WhatsApp only when the
 * same business has a *different* currently-healthy channel and a
 * verified owner phone (the existing escalation settings). Platform
 * admins are paged by email + the existing admin alerts list. There is
 * no platform-owned WhatsApp sender, so admin WhatsApp paging does not
 * exist — that is a stated limit, not a silent gap.
 *
 * Everything here is fail-open: before migration 122 is applied (or if
 * the ledger is unavailable) planning/delivery report `unavailable` and
 * incident recording continues unaffected. No recipient address or phone
 * is stored in the ledger or logged; recipients resolve at delivery time.
 */

const AUDIENCES = ["CUSTOMER", "ADMIN"] as const;
type Audience = (typeof AUDIENCES)[number];
type Channel = "EMAIL" | "WHATSAPP" | "IN_APP";

const MAX_ATTEMPTS = 4;
const RETRY_BACKOFF_MINUTES = [5, 15, 45];

function appUrl(path: string): string {
  const base = (
    process.env.APP_BASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    "https://app.drvotech.com"
  ).replace(/\/+$/, "");
  return base + path;
}

/** ChannelConnectionID embedded in an incident reference, when present. */
export function channelIdFromReference(referenceKey: string): string | null {
  const match = referenceKey.match(
    /^(?:wa-disc|wa):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):/,
  );
  return match ? match[1] : null;
}

type IncidentRow = {
  IncidentID: string;
  BusinessID: string;
  BusinessName: string | null;
  IncidentKind: string;
  ReferenceKey: string;
  DetailCode: string | null;
  Status: string;
  DetectedAtUtc: Date;
  ResolvedAtUtc: Date | null;
  ActiveChannelCount: number;
  LastInitialSentAtUtc: Date | null;
};

type LedgerRow = {
  IncidentID: string;
  Audience: string;
  Channel: string;
  Stage: string;
  Status: string;
};

export async function planDisconnectAlertNotifications(
  now: Date = new Date(),
): Promise<{ planned: number; suppressed: number; unavailable: boolean }> {
  if (process.env.WHATSAPP_DISCONNECT_ALERTS_ENABLED === "false") {
    return { planned: 0, suppressed: 0, unavailable: false };
  }
  try {
    const kinds = ALERTABLE_INCIDENT_KINDS.map((k) => `N'${k}'`).join(",");
    const incidents = await query<IncidentRow>(
      `SELECT TOP (200) i.IncidentID, i.BusinessID, b.Name AS BusinessName,
          i.IncidentKind, i.ReferenceKey, i.DetailCode, i.Status,
          i.DetectedAtUtc, i.ResolvedAtUtc,
          (SELECT COUNT(*) FROM dbo.TblChannelConnection c
            WHERE c.BusinessID = i.BusinessID AND c.Channel = N'WHATSAPP'
              AND c.Status = N'ACTIVE' AND c.IsActive = 1
              AND c.ExternalAccountKey IS NOT NULL) AS ActiveChannelCount,
          (SELECT MAX(n.SentAtUtc)
            FROM dbo.TblWhatsAppDisconnectAlertNotification n
            WHERE n.BusinessID = i.BusinessID AND n.Stage = N'INITIAL'
              AND n.Status = N'SENT' AND n.Channel IN (N'EMAIL', N'WHATSAPP')
              AND n.IncidentID <> i.IncidentID) AS LastInitialSentAtUtc
        FROM dbo.TblReliabilityIncident i
        LEFT JOIN dbo.TblBusiness b ON b.BusinessID = i.BusinessID
        WHERE i.IncidentKind IN (${kinds})
          AND (i.Status = N'OPEN'
               OR (i.Status = N'RESOLVED'
                   AND i.ResolvedAtUtc >= DATEADD(hour, -72, SYSUTCDATETIME())))
        ORDER BY i.DetectedAtUtc ASC`,
    );
    if (!incidents.recordset.length) {
      return { planned: 0, suppressed: 0, unavailable: false };
    }

    const ids = incidents.recordset.map((r) => `'${r.IncidentID}'`).join(",");
    const ledger = await query<LedgerRow>(
      `SELECT IncidentID, Audience, Channel, Stage, Status
         FROM dbo.TblWhatsAppDisconnectAlertNotification
        WHERE IncidentID IN (${ids})`,
    );
    const byIncidentAudience = new Map<string, LedgerRow[]>();
    for (const row of ledger.recordset) {
      const key = `${row.IncidentID}|${row.Audience}`;
      const list = byIncidentAudience.get(key) ?? [];
      list.push(row);
      byIncidentAudience.set(key, list);
    }

    let planned = 0;
    let suppressed = 0;
    for (const incident of incidents.recordset) {
      for (const audience of AUDIENCES) {
        const rows =
          byIncidentAudience.get(`${incident.IncidentID}|${audience}`) ?? [];
        const due = nextDueNotification(
          {
            kind: incident.IncidentKind,
            detailCode: incident.DetailCode,
            detectedAtMs: new Date(incident.DetectedAtUtc).getTime(),
            resolvedAtMs: incident.ResolvedAtUtc
              ? new Date(incident.ResolvedAtUtc).getTime()
              : null,
            recordedStages: [...new Set(rows.map((r) => r.Stage as AlertStage))],
            sentStages: [
              ...new Set(
                rows
                  .filter(
                    (r) =>
                      r.Status === "SENT" &&
                      r.Stage !== "RECOVERED" &&
                      r.Channel !== "IN_APP",
                  )
                  .map((r) => r.Stage as AlertStage),
              ),
            ],
            lastInitialSentAtMs: incident.LastInitialSentAtUtc
              ? new Date(incident.LastInitialSentAtUtc).getTime()
              : null,
          },
          now.getTime(),
        );
        if (!due) continue;

        const channels: Channel[] =
          audience === "CUSTOMER"
            ? [
                "EMAIL",
                "IN_APP",
                // WhatsApp only via a different healthy channel of the
                // same business; delivery re-verifies live health.
                ...(incident.ActiveChannelCount >= 2
                  ? (["WHATSAPP"] as Channel[])
                  : []),
              ]
            : ["EMAIL", "IN_APP"];

        // One atomic insert for the whole (incident, audience, stage) so a
        // partial failure can never strand a stage with missing channels;
        // the unique key + NOT EXISTS make concurrent planners idempotent.
        const values = channels
          .map((channel) => {
            const status = due.suppressedByCooldown
              ? "SKIPPED"
              : channel === "IN_APP"
                ? "SENT"
                : "PENDING";
            const error = due.suppressedByCooldown ? "N'COOLDOWN'" : "NULL";
            const sentAt = status === "SENT" ? "SYSUTCDATETIME()" : "NULL";
            return `(N'${channel}', N'${status}', ${error}, ${sentAt})`;
          })
          .join(",");
        const inserted = await query<{ NotificationID: string }>(
          `INSERT INTO dbo.TblWhatsAppDisconnectAlertNotification
             (BusinessID, IncidentID, Audience, Channel, Stage, Status,
              LastErrorCode, SentAtUtc)
           OUTPUT INSERTED.NotificationID
           SELECT @businessId, @incidentId, @audience, v.Channel, @stage,
                  v.Status, v.LastErrorCode, v.SentAtUtc
             FROM (VALUES ${values}) AS v(Channel, Status, LastErrorCode, SentAtUtc)
            WHERE NOT EXISTS (
              SELECT 1 FROM dbo.TblWhatsAppDisconnectAlertNotification n
               WHERE n.IncidentID = @incidentId AND n.Audience = @audience
                 AND n.Channel = v.Channel AND n.Stage = @stage)`,
          [
            { name: "businessId", type: sql.UniqueIdentifier, value: incident.BusinessID },
            { name: "incidentId", type: sql.UniqueIdentifier, value: incident.IncidentID },
            { name: "audience", type: sql.NVarChar(16), value: audience },
            { name: "stage", type: sql.NVarChar(24), value: due.stage },
          ],
        );
        if (inserted.recordset.length) {
          if (due.suppressedByCooldown) suppressed++;
          else planned++;
        }
      }
    }
    return { planned, suppressed, unavailable: false };
  } catch (error) {
    // Fail open: migration 122 not applied yet, or ledger unavailable.
    // Incident recording and the rest of the audit tick must continue.
    console.warn("[disconnect-alerts] plan_unavailable", {
      code: error instanceof Error ? error.name : "UNKNOWN",
    });
    return { planned: 0, suppressed: 0, unavailable: true };
  }
}

type Claimed = {
  NotificationID: string;
  BusinessID: string;
  IncidentID: string;
  Audience: Audience;
  Channel: Channel;
  Stage: AlertStage;
  Attempts: number;
};

export type DisconnectAlertDeps = {
  emailProvider?: EmailProvider;
  emailEnabled?: boolean;
  sendWhatsApp?: typeof sendAccountMessage;
  accountStatus?: typeof getAccountStatus;
};

export async function deliverNextDisconnectAlert(
  deps: DisconnectAlertDeps = {},
): Promise<"IDLE" | "SENT" | "RETRY" | "SKIPPED" | "FAILED" | "UNAVAILABLE"> {
  if (process.env.WHATSAPP_DISCONNECT_ALERTS_ENABLED === "false") return "IDLE";
  try {
    // Crash recovery is observation-only, like the escalation notifier:
    // a send that may have happened is never replayed automatically.
    await query(
      `UPDATE dbo.TblWhatsAppDisconnectAlertNotification
          SET Status = N'UNKNOWN', LastErrorCode = N'WORKER_CRASH_SEND_UNCERTAIN',
              UpdatedAtUtc = SYSUTCDATETIME()
        WHERE Status = N'SENDING'
          AND ClaimedAtUtc < DATEADD(minute, -10, SYSUTCDATETIME())`,
    );
    const claimed = await query<Claimed>(
      `;WITH due AS (
         SELECT TOP (1) * FROM dbo.TblWhatsAppDisconnectAlertNotification
           WITH (UPDLOCK, READPAST, ROWLOCK)
          WHERE Status = N'PENDING' AND NotBeforeUtc <= SYSUTCDATETIME()
          ORDER BY NotBeforeUtc, CreatedAtUtc
       )
       UPDATE due
          SET Status = N'SENDING', ClaimedAtUtc = SYSUTCDATETIME(),
              Attempts = Attempts + 1, UpdatedAtUtc = SYSUTCDATETIME()
       OUTPUT INSERTED.NotificationID, INSERTED.BusinessID, INSERTED.IncidentID,
              INSERTED.Audience, INSERTED.Channel, INSERTED.Stage,
              INSERTED.Attempts;`,
    );
    const job = claimed.recordset[0];
    if (!job) return "IDLE";

    const finalize = async (
      status: string,
      code: string | null,
      retryInMinutes?: number,
    ) => {
      await query(
        `UPDATE dbo.TblWhatsAppDisconnectAlertNotification
            SET Status = @status, LastErrorCode = @code,
                SentAtUtc = CASE WHEN @status = N'SENT'
                                 THEN SYSUTCDATETIME() ELSE SentAtUtc END,
                NotBeforeUtc = CASE WHEN @retryMinutes IS NOT NULL
                  THEN DATEADD(minute, @retryMinutes, SYSUTCDATETIME())
                  ELSE NotBeforeUtc END,
                UpdatedAtUtc = SYSUTCDATETIME()
          WHERE NotificationID = @id AND Status = N'SENDING'`,
        [
          { name: "id", type: sql.UniqueIdentifier, value: job.NotificationID },
          { name: "status", type: sql.NVarChar(16), value: status },
          { name: "code", type: sql.NVarChar(80), value: code },
          { name: "retryMinutes", type: sql.Int, value: retryInMinutes ?? null },
        ],
      );
    };
    const retryOrFail = async (code: string) => {
      if (job.Attempts < MAX_ATTEMPTS) {
        await finalize(
          "PENDING",
          code,
          RETRY_BACKOFF_MINUTES[Math.min(job.Attempts - 1, RETRY_BACKOFF_MINUTES.length - 1)],
        );
        return "RETRY" as const;
      }
      await finalize("FAILED", code);
      return "FAILED" as const;
    };

    const incidentResult = await query<{
      IncidentKind: string;
      ReferenceKey: string;
      DetailCode: string | null;
      Status: string;
      DetectedAtUtc: Date;
      BusinessName: string | null;
    }>(
      `SELECT i.IncidentKind, i.ReferenceKey, i.DetailCode, i.Status,
              i.DetectedAtUtc, b.Name AS BusinessName
         FROM dbo.TblReliabilityIncident i
         LEFT JOIN dbo.TblBusiness b ON b.BusinessID = i.BusinessID
        WHERE i.IncidentID = @incidentId AND i.BusinessID = @businessId`,
      [
        { name: "incidentId", type: sql.UniqueIdentifier, value: job.IncidentID },
        { name: "businessId", type: sql.UniqueIdentifier, value: job.BusinessID },
      ],
    );
    const incident = incidentResult.recordset[0];
    if (!incident) {
      await finalize("SKIPPED", "INCIDENT_GONE");
      return "SKIPPED";
    }
    // Never page "still disconnected" for an episode that already
    // recovered while the row waited, and never page RECOVERED for an
    // episode that reopened.
    if (job.Stage !== "RECOVERED" && incident.Status !== "OPEN") {
      await finalize("SKIPPED", "INCIDENT_RESOLVED");
      return "SKIPPED";
    }
    if (job.Stage === "RECOVERED" && incident.Status === "OPEN") {
      await finalize("SKIPPED", "INCIDENT_REOPENED");
      return "SKIPPED";
    }

    const copy = disconnectAlertCopy({
      audience: job.Audience,
      stage: job.Stage,
      kind: incident.IncidentKind,
      detailCode: incident.DetailCode,
      businessName: incident.BusinessName ?? "البيزنس",
      detectedAtMs: new Date(incident.DetectedAtUtc).getTime(),
      nowMs: Date.now(),
      appUrl: appUrl(
        job.Audience === "ADMIN" ? "/admin/whatsapp" : "/dashboard/whatsapp",
      ),
    });

    if (job.Channel === "EMAIL") {
      const enabled = deps.emailEnabled ?? isEmailDeliveryEnabled();
      if (!enabled) {
        // Fail open: in-app visibility still exists; do not retry forever
        // for a deployment that has no email provider configured.
        await finalize("SKIPPED", "EMAIL_NOT_CONFIGURED");
        return "SKIPPED";
      }
      const recipients = await resolveEmailRecipients(job);
      if (!recipients.length) {
        await finalize("SKIPPED", "NO_RECIPIENT");
        return "SKIPPED";
      }
      const provider = deps.emailProvider ?? getEmailProvider();
      let sent = 0;
      let lastError: unknown = null;
      for (const to of recipients) {
        try {
          const result = await provider.send({
            to,
            subject: copy.subject,
            textBody: copy.textBody,
          });
          if (result.status === "SENT") sent++;
        } catch (error) {
          lastError = error;
        }
      }
      if (sent > 0) {
        await finalize("SENT", null);
        return "SENT";
      }
      // A duplicate alert email after an ambiguous transport failure is
      // low-harm next to a silently lost disconnect page, so email (unlike
      // WhatsApp) retries with bounded backoff.
      void lastError;
      return retryOrFail("EMAIL_SEND_FAILED");
    }

    if (job.Channel === "WHATSAPP") {
      const alternate = await resolveAlternateWhatsAppChannel(job, incident.ReferenceKey, deps);
      if (!alternate) {
        await finalize("SKIPPED", "NO_ALTERNATE_CHANNEL");
        return "SKIPPED";
      }
      try {
        const send = deps.sendWhatsApp ?? sendAccountMessage;
        const result = await send({
          accountKey: alternate.accountKey,
          phone: alternate.ownerPhone,
          message: `${copy.subject}\n${copy.textBody}`,
          idempotencyKey: `wa-disc-alert:${job.NotificationID}`,
        });
        if (result.success && result.messageId) {
          await finalize("SENT", null);
          return "SENT";
        }
        if (["NOT_READY", "NOT_STARTED", "LOGGED_OUT"].includes(result.code ?? "")) {
          return retryOrFail(result.code ?? "NOT_READY");
        }
        await finalize("UNKNOWN", result.code ?? "SEND_RESULT_UNKNOWN");
        return "FAILED";
      } catch (error) {
        const code =
          error instanceof WhatsAppRuntimeError ? error.code : "SEND_ERROR";
        if (["NOT_READY", "NOT_STARTED", "LOGGED_OUT"].includes(code)) {
          return retryOrFail(code);
        }
        // Ambiguous WhatsApp outcome: never replay with a new attempt.
        await finalize("UNKNOWN", code);
        return "FAILED";
      }
    }

    // IN_APP rows are inserted as SENT by the planner; a PENDING one is
    // a data anomaly — close it without paging anyone.
    await finalize("SKIPPED", "IN_APP_NOT_DELIVERABLE");
    return "SKIPPED";
  } catch (error) {
    console.warn("[disconnect-alerts] deliver_unavailable", {
      code: error instanceof Error ? error.name : "UNKNOWN",
    });
    return "UNAVAILABLE";
  }
}

async function resolveEmailRecipients(job: Claimed): Promise<string[]> {
  if (job.Audience === "CUSTOMER") {
    const r = await query<{ Email: string }>(
      `SELECT TOP (3) u.Email
         FROM dbo.TblBusinessMember m
         JOIN dbo.TblUser u ON u.UserID = m.UserID
        WHERE m.BusinessID = @businessId AND m.Role = N'OWNER'
          AND m.Status = N'ACTIVE'
        ORDER BY m.CreatedAtUtc, m.UserID`,
      [{ name: "businessId", type: sql.UniqueIdentifier, value: job.BusinessID }],
    );
    return [...new Set(r.recordset.map((row) => row.Email).filter(Boolean))];
  }
  const r = await query<{ Email: string }>(
    `SELECT TOP (10) u.Email
       FROM dbo.TblPlatformAdmin a
       JOIN dbo.TblUser u ON u.UserID = a.UserID
      WHERE a.IsActive = 1
      ORDER BY a.CreatedAtUtc, a.UserID`,
  );
  const fromDb = r.recordset.map((row) => row.Email).filter(Boolean);
  if (fromDb.length) return [...new Set(fromDb)];
  // Deployment fallback when no platform admin rows exist yet.
  return (process.env.DRVO_ALERT_ADMIN_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.includes("@"));
}

async function resolveAlternateWhatsAppChannel(
  job: Claimed,
  referenceKey: string,
  deps: DisconnectAlertDeps,
): Promise<{ accountKey: string; ownerPhone: string } | null> {
  const setting = await query<{
    OwnerPhone: string | null;
    IsEnabled: boolean;
    PhoneVerifiedAtUtc: Date | null;
  }>(
    `SELECT OwnerPhone, IsEnabled, PhoneVerifiedAtUtc
       FROM dbo.TblHumanEscalationSetting WHERE BusinessID = @businessId`,
    [{ name: "businessId", type: sql.UniqueIdentifier, value: job.BusinessID }],
  );
  const cfg = setting.recordset[0];
  if (!cfg?.IsEnabled || !cfg.OwnerPhone || !cfg.PhoneVerifiedAtUtc) return null;

  const incidentChannelId = channelIdFromReference(referenceKey);
  const candidates = await query<{
    ChannelConnectionID: string;
    ExternalAccountKey: string;
  }>(
    `SELECT TOP (5) ChannelConnectionID, ExternalAccountKey
       FROM dbo.TblChannelConnection
      WHERE BusinessID = @businessId AND Channel = N'WHATSAPP'
        AND Status = N'ACTIVE' AND IsActive = 1
        AND ExternalAccountKey IS NOT NULL
        AND (@incidentChannelId IS NULL
             OR ChannelConnectionID <> @incidentChannelId)`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: job.BusinessID },
      {
        name: "incidentChannelId",
        type: sql.UniqueIdentifier,
        value: incidentChannelId,
      },
    ],
  );
  const statusOf = deps.accountStatus ?? getAccountStatus;
  for (const candidate of candidates.recordset) {
    try {
      const live = await statusOf(candidate.ExternalAccountKey);
      if (live.state === "READY" && live.ready) {
        return {
          accountKey: candidate.ExternalAccountKey,
          ownerPhone: cfg.OwnerPhone,
        };
      }
    } catch {
      // Candidate not verifiably healthy — try the next one.
    }
  }
  return null;
}
