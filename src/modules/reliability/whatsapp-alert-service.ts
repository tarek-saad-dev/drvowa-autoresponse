import { query, sql } from "@/lib/db";
import { getAccountStatus } from "@/modules/channels/runtime-client";
import { buildIncidentView } from "@/modules/channels/incident-view";
import { shouldReconcileRecoveredConnection } from "@/modules/channels/connection-lifecycle";
import { ALERT_KIND, planIncidentAlerts } from "@/modules/reliability/whatsapp-alert-policy";
import {
  ALERTABLE_INCIDENT_KINDS,
  DISCONNECT_INCIDENT_KIND,
  classifySessionObservation,
  disconnectReference,
} from "@/modules/reliability/whatsapp-disconnect-alert-policy";

// Round-robin cursor prevents repeatedly scanning the first accounts.
// Single existing AI worker owns the tick; SQL unique key protects retries.
let cursor: string | null = null;
type AccountRow = { BusinessID: string; ChannelConnectionID: string; ExternalAccountKey: string; RuntimeEngine: string; Status: string; IsActive: boolean; ObservedVersion: string };
function params(row: AccountRow, reference: string, code: string) {
  return [
    { name: "businessId", type: sql.UniqueIdentifier, value: row.BusinessID },
    { name: "kind", type: sql.NVarChar(48), value: ALERT_KIND },
    { name: "reference", type: sql.NVarChar(256), value: reference },
    { name: "code", type: sql.NVarChar(64), value: code },
  ];
}

/**
 * One bounded scan tick (existing 60s audit cadence, 8 accounts
 * round-robin). Records two incident families in TblReliabilityIncident:
 * - WHATSAPP_RUNTIME_INCIDENT from the V7 runtime incidentMonitor
 *   (unchanged behavior);
 * - WHATSAPP_DISCONNECTED when a session that is expected to be connected
 *   is observed disconnected / logged out / stuck reconnecting, on any
 *   engine. Intentional stops and admin-disabled rows never open an
 *   episode, and they close an open one without a "recovered" page.
 * Paging itself is planned/delivered separately
 * (whatsapp-disconnect-alert-service.ts) and is fail-open.
 */
export async function scanWhatsAppIncidentAlerts() {
  const result = await query<AccountRow>(
    `SELECT TOP (8) BusinessID, ChannelConnectionID, ExternalAccountKey,
        ISNULL(RuntimeEngine,N'BAILEYS_V6') AS RuntimeEngine, Status, IsActive,
        CONVERT(nvarchar(33),UpdatedAtUtc,126) AS ObservedVersion
      FROM dbo.TblChannelConnection
      WHERE Channel=N'WHATSAPP' AND Provider=N'BAILEYS'
        AND ExternalAccountKey IS NOT NULL
        AND Status IN (N'ACTIVE',N'ERROR',N'DISCONNECTED',N'INACTIVE')
        AND (@cursor IS NULL OR ChannelConnectionID>@cursor)
      ORDER BY ChannelConnectionID`,
    [{ name: "cursor", type: sql.UniqueIdentifier, value: cursor }],
  );
  if (!result.recordset.length) { cursor = null; return { checked: 0, unavailable: 0 }; }
  let unavailable = 0;
  for (const row of result.recordset) {
    cursor = row.ChannelConnectionID;
    try {
      const live = await getAccountStatus(row.ExternalAccountKey);
      // An automatic runtime recovery can otherwise leave SQL ERROR forever
      // until a customer opens settings. Update only the observed error row,
      // with a version/identity guard. Never auto-enable an intentionally
      // disconnected or admin-disabled channel; never change other fields.
      if (shouldReconcileRecoveredConnection(
        {status:row.Status,isActive:row.IsActive,runtimeEngine:row.RuntimeEngine},
        live,
      )) {
        await query(
          `UPDATE dbo.TblChannelConnection
            SET Status=N'ACTIVE',IsActive=1,UpdatedAtUtc=SYSUTCDATETIME()
            WHERE BusinessID=@businessId AND ChannelConnectionID=@channelId
              AND ExternalAccountKey=@accountKey AND ISNULL(RuntimeEngine,N'BAILEYS_V6')=@engine
              AND Status=N'ERROR' AND IsActive=0
              AND CONVERT(nvarchar(33),UpdatedAtUtc,126)=@version`,
          [
            {name:"businessId",type:sql.UniqueIdentifier,value:row.BusinessID},
            {name:"channelId",type:sql.UniqueIdentifier,value:row.ChannelConnectionID},
            {name:"accountKey",type:sql.NVarChar(256),value:row.ExternalAccountKey},
            {name:"engine",type:sql.NVarChar(32),value:row.RuntimeEngine},
            {name:"version",type:sql.NVarChar(33),value:row.ObservedVersion},
          ],
        );
      }

      const view = row.RuntimeEngine === "BAILEYS_V7"
        ? buildIncidentView(live.incidentMonitor)
        : null;
      const decision = classifySessionObservation({
        dbStatus: row.Status,
        isActive: Boolean(row.IsActive),
        liveState: live.state,
        liveReady: Boolean(live.ready),
        lastConnectedAt: live.lastConnectedAt,
        lastDisconnectAt: live.lastDisconnectAt,
        activeIncidentCodes: view && !view.stale
          ? view.active.map((i) => i.issue)
          : [],
        nowMs: Date.now(),
      });
      if (decision.action === "open") {
        const reference = disconnectReference(
          row.ChannelConnectionID,
          live.lastConnectedAt,
        );
        await query(
          `MERGE dbo.TblReliabilityIncident WITH(HOLDLOCK) AS target
           USING (SELECT @businessId AS BusinessID,@kind AS IncidentKind,@reference AS ReferenceKey) AS source
           ON target.BusinessID=source.BusinessID AND target.IncidentKind=source.IncidentKind AND target.ReferenceKey=source.ReferenceKey
           WHEN MATCHED THEN UPDATE SET
             Status=N'OPEN',
             DetectedAtUtc=CASE WHEN target.Status=N'RESOLVED'
                                THEN SYSUTCDATETIME() ELSE target.DetectedAtUtc END,
             ResolvedAtUtc=NULL,
             LastSeenAtUtc=SYSUTCDATETIME(),
             DetailCode=CASE WHEN target.Status=N'OPEN'
                              AND target.DetailCode IN (N'LOGGED_OUT',N'QR_REQUIRED',N'SOCKET_REVIEW')
                              AND @code NOT IN (N'LOGGED_OUT',N'QR_REQUIRED',N'SOCKET_REVIEW')
                             THEN target.DetailCode ELSE @code END
           WHEN NOT MATCHED THEN INSERT(BusinessID,IncidentKind,ReferenceKey,DetailCode)
           VALUES(@businessId,@kind,@reference,@code);`,
          [
            { name: "businessId", type: sql.UniqueIdentifier, value: row.BusinessID },
            { name: "kind", type: sql.NVarChar(48), value: DISCONNECT_INCIDENT_KIND },
            { name: "reference", type: sql.NVarChar(256), value: reference },
            { name: "code", type: sql.NVarChar(64), value: decision.code },
          ],
        );
      } else if (
        decision.action === "resolve" ||
        decision.reason === "intentionally_stopped" ||
        decision.reason === "admin_disabled"
      ) {
        // READY closes the episode as a genuine recovery; an intentional
        // stop / admin disable closes it distinctly so no "back online"
        // page is sent and escalations stop.
        await query(
          `UPDATE dbo.TblReliabilityIncident
              SET Status=N'RESOLVED',ResolvedAtUtc=SYSUTCDATETIME(),
                  LastSeenAtUtc=SYSUTCDATETIME(),DetailCode=@code
            WHERE BusinessID=@businessId AND IncidentKind=@kind
              AND ReferenceKey LIKE @prefix AND Status=N'OPEN'`,
          [
            { name: "businessId", type: sql.UniqueIdentifier, value: row.BusinessID },
            { name: "kind", type: sql.NVarChar(48), value: DISCONNECT_INCIDENT_KIND },
            {
              name: "prefix",
              type: sql.NVarChar(256),
              value: `wa-disc:${row.ChannelConnectionID}:%`,
            },
            {
              name: "code",
              type: sql.NVarChar(64),
              value: decision.action === "resolve"
                ? "RECONNECTED"
                : "INTENTIONALLY_STOPPED",
            },
          ],
        );
      }

      if (row.RuntimeEngine !== "BAILEYS_V7") continue;
      if (!view || view.stale) { unavailable++; continue; }
      const actions = planIncidentAlerts(row.ChannelConnectionID, view);
      for (const event of actions.open) {
        await query(
          `MERGE dbo.TblReliabilityIncident WITH(HOLDLOCK) AS target
           USING (SELECT @businessId AS BusinessID,@kind AS IncidentKind,@reference AS ReferenceKey) AS source
           ON target.BusinessID=source.BusinessID AND target.IncidentKind=source.IncidentKind AND target.ReferenceKey=source.ReferenceKey
           WHEN MATCHED AND target.Status=N'OPEN' THEN UPDATE SET LastSeenAtUtc=SYSUTCDATETIME(), DetailCode=@code
           WHEN NOT MATCHED THEN INSERT(BusinessID,IncidentKind,ReferenceKey,DetailCode)
           VALUES(@businessId,@kind,@reference,@code);`, params(row, event.reference, event.code));
      }
      for (const event of actions.close) {
        // Missing/stale samples never resolve an incident; explicit interruption
        // is recorded distinctly and does not assert that the fault was repaired.
        await query(
          `UPDATE dbo.TblReliabilityIncident
            SET Status=N'RESOLVED',ResolvedAtUtc=SYSUTCDATETIME(),LastSeenAtUtc=SYSUTCDATETIME(),DetailCode=@code
            WHERE BusinessID=@businessId AND IncidentKind=@kind AND ReferenceKey=@reference AND Status=N'OPEN'`,
          params(row, event.reference, event.code));
      }
    } catch { unavailable++; }
  }
  if (result.recordset.length < 8) cursor = null;
  return { checked: result.recordset.length, unavailable };
}

const ALERT_KINDS_SQL = ALERTABLE_INCIDENT_KINDS.map((k) => `N'${k}'`).join(",");

export async function getWhatsAppAdminAlertCount() {
  const r = await query<{ total: number; stale: number }>(
    `SELECT COUNT(*) AS total,
        COUNT(CASE WHEN LastSeenAtUtc < DATEADD(minute,-5,SYSUTCDATETIME()) THEN 1 END) AS stale
      FROM dbo.TblReliabilityIncident
      WHERE IncidentKind IN (${ALERT_KINDS_SQL}) AND Status=N'OPEN'`,
  );
  return { total: Number(r.recordset[0]?.total ?? 0), stale: Number(r.recordset[0]?.stale ?? 0) };
}

export async function listOpenWhatsAppAdminAlerts() {
  const r = await query<{ IncidentID: string; BusinessName: string | null; IncidentKind: string; DetailCode: string | null; DetectedAtUtc: Date; LastSeenAtUtc: Date; Stale: boolean }>(
    `SELECT TOP (100) i.IncidentID,b.Name AS BusinessName,i.IncidentKind,i.DetailCode,i.DetectedAtUtc,i.LastSeenAtUtc,
       CAST(CASE WHEN i.LastSeenAtUtc<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 1 ELSE 0 END AS bit) AS Stale
       FROM dbo.TblReliabilityIncident i LEFT JOIN dbo.TblBusiness b ON b.BusinessID=i.BusinessID
       WHERE i.IncidentKind IN (${ALERT_KINDS_SQL}) AND i.Status=N'OPEN'
       ORDER BY i.DetectedAtUtc DESC`,
  );
  return r.recordset;
}
