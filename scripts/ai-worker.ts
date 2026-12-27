/**
 * DRVOWA AI reply worker — durable job processor.
 * Production: run as drvowa-ai-worker.service via `npm run ai:worker`.
 *
 * Never processes Gemini inside the inbound HTTP request path.
 * Graceful SIGTERM/SIGINT: stop claiming, drain in-flight (heartbeats continue),
 * close pool on clean drain; force-exit on deadline without mutating jobs.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { getPool } from "../src/lib/db";
import { deliverNextEscalationNotification } from "../src/modules/escalations/notifier";
import { deliverNextCustomerHoldMessage } from "../src/modules/escalations/customer-hold";
import { createAiWorkerRunner } from "../src/modules/ai/worker-runner";
import { resumeDueHumanConversations } from "../src/modules/ai/bulk-resume-service";
import { runReliabilityAudit } from "../src/modules/reliability/service";
import { reportDataHealth } from "../src/modules/reliability/data-health";
import { scanWhatsAppIncidentAlerts } from "../src/modules/reliability/whatsapp-alert-service";
import {
  deliverNextDisconnectAlert,
  planDisconnectAlertNotifications,
} from "../src/modules/reliability/whatsapp-disconnect-alert-service";
import { scanPulseBatch } from "../src/modules/pulse/scanner";
import { runPulseShadowBatch } from "../src/modules/pulse/shadow-worker";
import { runNextResetCleanup,runNextRetentionCleanup } from "../src/modules/messaging/privacy-purge-service";
import { createIndependentExpirationShadow } from "../src/modules/messaging/independent-expiration-shadow";
import { processNextCampaignDelivery } from "../src/modules/messaging/campaign-delivery-worker";
import {
  resolveHeartbeatMs,
  resolveLeaseSeconds,
  resolveShutdownDeadlineMs,
} from "../src/modules/ai/lease";

function loadDotEnvIfPresent(): void {
  // Prefer .env.local (dev secrets) then .env — same order as Next.js.
  for (const name of [".env.production.local", ".env.local", ".env"]) {
    const envPath = resolve(process.cwd(), name);
    if (!existsSync(envPath)) continue;
    const text = readFileSync(envPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
}

function getConcurrency(): number {
  const raw = Number(process.env.AI_WORKER_CONCURRENCY || 2);
  if (!Number.isInteger(raw) || raw < 1) return 2;
  return Math.min(raw, 8);
}

function getPollMs(): number {
  const raw = Number(process.env.AI_WORKER_POLL_MS || 250);
  if (!Number.isFinite(raw) || raw < 100) return 250;
  return Math.min(raw, 5_000);
}

async function main(): Promise<void> {
  // Deploy gate: reaching here proves the full worker module graph loads
  // under plain Node/tsx (Next-only modules like "server-only" break it).
  if (process.argv.includes("--check")) {
    console.log("[ai-worker] check_ok");
    return;
  }

  loadDotEnvIfPresent();
  await getPool();

  const runner = createAiWorkerRunner({
    concurrency: getConcurrency(),
    pollMs: getPollMs(),
    leaseSeconds: resolveLeaseSeconds(),
    heartbeatMs: resolveHeartbeatMs(),
    shutdownDeadlineMs: resolveShutdownDeadlineMs(),
  });

  // Dedicated durable notification queue: no AI generation and no inbound replay.
  let stoppingNotifications = false;
  let notificationBusy = false;
  const notificationTick = async () => {
    if (stoppingNotifications || notificationBusy) return;
    notificationBusy = true;
    try {
      await deliverNextEscalationNotification();
      // WhatsApp disconnect paging shares this durable-queue tick;
      // fail-open inside, never blocks escalation delivery.
      await deliverNextDisconnectAlert();
    } catch (error) {
      console.error("[escalation-worker] tick_failed", {
        code: error instanceof Error ? error.name : "UNKNOWN",
      });
    } finally { notificationBusy = false; }
  };
  const notificationTimer = setInterval(() => void notificationTick(), 5_000);
  void notificationTick();

  // Programmed customer hold / delay apologies while waiting for a human agent.
  let stoppingCustomerHold = false;
  let customerHoldBusy = false;
  const customerHoldTick = async () => {
    if (stoppingCustomerHold || customerHoldBusy) return;
    customerHoldBusy = true;
    try {
      const outcome = await deliverNextCustomerHoldMessage();
      if (outcome === "SENT") {
        console.info("[customer-hold] sent");
      }
    } catch (error) {
      console.error("[customer-hold] tick_failed", {
        code: error instanceof Error ? error.name : "UNKNOWN",
      });
    } finally { customerHoldBusy = false; }
  };
  const customerHoldTimer = setInterval(() => void customerHoldTick(), 5_000);
  void customerHoldTick();
  
  // 30 minutes since the last human reply, never from midnight or initial handoff.
  // Each sweep is idempotent and refuses open escalations / safety pauses.
  let stoppingDailyResume = false;
  let dailyResumeBusy = false;
  const dailyResumeTick = async () => {
    if (stoppingDailyResume || dailyResumeBusy) return;
    dailyResumeBusy = true;
    try {
      const resumed = await resumeDueHumanConversations();
      if (resumed > 0) console.info("[ai-worker] human_timeout_resumed", { resumed });
    } catch (error) {
      console.error("[ai-worker] daily_handoff_failed", {
        code: error instanceof Error ? error.name : "UNKNOWN",
      });
    } finally { dailyResumeBusy = false; }
  };
  const dailyResumeTimer = setInterval(() => void dailyResumeTick(), 60_000);
  void dailyResumeTick();
  // Read-only reconciliation; never blindly resend ambiguous WhatsApp results.
  let stoppingAudit = false;
  let auditBusy = false;
  let dataHealthBusy=false,nextDataHealthAt=0;
  const auditTick = async () => {
    if (stoppingAudit || auditBusy) return;
    auditBusy = true;
    // Existing audit cadence, one metadata sample per hour. No new daemon,
    // no per-message scans, no writes and no contention with AI pool.
    if(!dataHealthBusy && Date.now()>=nextDataHealthAt && process.env.DRVO_DATA_HEALTH_ENABLED!=="false"){
      dataHealthBusy=true;nextDataHealthAt=Date.now()+60*60_000;
      void reportDataHealth().catch(()=>console.warn("[data-health] CHECK_UNAVAILABLE")).finally(()=>{dataHealthBusy=false;});
    }
    try {
      const result = await runReliabilityAudit();
      if (result.receiptIncidents || result.aiIncidents) console.info("[reliability] incidents_detected", result);
    } catch (error) {
      console.error("[reliability] audit_failed", { code: error instanceof Error ? error.name : "UNKNOWN" });
    } finally {
      try {
        if (!stoppingAudit && process.env.WHATSAPP_INCIDENT_ALERTS_ENABLED !== "false") {
          const result = await scanWhatsAppIncidentAlerts();
          if (result.unavailable) console.warn("[reliability] whatsapp_alert_scan_partial", result);
          const planned = await planDisconnectAlertNotifications();
          if (planned.planned || planned.suppressed) {
            console.info("[reliability] disconnect_alerts_planned", planned);
          }
        }
      } catch (error) {
        console.warn("[reliability] whatsapp_alert_scan_failed", { code: error instanceof Error ? error.name : "UNKNOWN" });
      } finally { auditBusy = false; }
    }
  };
  const auditTimer = setInterval(() => void auditTick(), 60_000);
  void auditTick();
  // Passive, cost-free analytics worker; bounded batches and no outgoing messages.
  let stoppingPulse = false;
  let pulseBusy = false;
  const pulseTick = async () => {
    if (stoppingPulse || pulseBusy || process.env.PULSE_SCANNER_ENABLED === "false") return;
    pulseBusy = true;
    try {
      const scanned = await scanPulseBatch(160);
      // Opt-in only. At most 24 assessments globally per UTC day; never writes to action queues.
      if (process.env.PULSE_AI_SHADOW_ENABLED !== "false") await runPulseShadowBatch();
      if (scanned > 0) console.info("[pulse] messages_scanned", { scanned });
    } catch (error) {
      console.warn("[pulse] scan_unavailable", { reason: error instanceof Error ? error.name : "UNKNOWN" });
    } finally { pulseBusy = false; }
  };
  const pulseTimer = setInterval(() => void pulseTick(), 30_000);
  void pulseTick();
  // Durable, explicit opt-in-only marketing campaigns. One send per tick,
  // with SQL account throttling, live STOP recheck and ambiguous-result fencing.
  let stoppingCampaigns = false;
  let campaignsBusy = false;
  const campaignTick = async () => {
    if (stoppingCampaigns || campaignsBusy) return;
    campaignsBusy = true;
    try {
      const outcome = await processNextCampaignDelivery();
      if (outcome === "SENT" || outcome === "UNKNOWN" || outcome === "FAILED") {
        console.info("[campaign-worker] attempt_finished", { outcome });
      }
    } catch (error) {
      console.warn("[campaign-worker] tick_failed", {
        code: error instanceof Error ? error.name : "UNKNOWN",
      });
    } finally { campaignsBusy = false; }
  };
  const campaignTimer = setInterval(() => void campaignTick(), 10_000);
  void campaignTick();

  let stoppingResetCleanup=false;
  let resetCleanupTask:Promise<void>|null=null;
  const resetCleanupTick=()=>{
    if(stoppingResetCleanup||resetCleanupTask||process.env.DRVO_PRIVACY_RESET_CLEANUP_ENABLED!=="true")return;
    resetCleanupTask=runNextResetCleanup().then(result=>{
      if(result&&(result.purged||result.deletedFiles))console.info("[privacy-reset] batch",result);
    }).catch(error=>{console.warn("[privacy-reset] batch_failed",{code:error instanceof Error?error.name:"UNKNOWN"});}).finally(()=>{resetCleanupTask=null;});
  };
  const resetCleanupTimer=setInterval(resetCleanupTick,10_000);
  resetCleanupTick();

  let stoppingRetention=false;
  let retentionTask:Promise<void>|null=null;
  let shadowTask:Promise<void>|null=null;
  const independentShadow=createIndependentExpirationShadow();
  const retentionTick=()=>{
    if(stoppingRetention||retentionTask||shadowTask)return;
    // Legacy cleanup keeps priority. Shadow is read-only and opt-in, and
    // reuses this timer; do not compete with the existing cleanup tasks.
    if(process.env.DRVO_PRIVACY_RETENTION_ENABLED!=="true"){
      if(resetCleanupTask||process.env.DRVO_INDEPENDENT_EXPIRATION_SHADOW!=="true")return;
      shadowTask=independentShadow.tick().then(report=>{if(report)console.info("[independent-expiry-shadow]",report);}).catch(()=>console.warn("[independent-expiry-shadow] CHECK_UNAVAILABLE")).finally(()=>{shadowTask=null;});
      return;
    }
    retentionTask=runNextRetentionCleanup().then(result=>{if(result&&(result.purged||result.deletedFiles))console.info("[privacy-retention] batch",result);}).catch(error=>{console.warn("[privacy-retention] batch_failed",{code:error instanceof Error?error.name:"UNKNOWN"});}).finally(()=>{retentionTask=null;});
  };
  const retentionTimer=setInterval(retentionTick,30_000);retentionTick();
  const shutdown = () => {
    stoppingRetention=true;clearInterval(retentionTimer);
    stoppingResetCleanup=true;
    clearInterval(resetCleanupTimer);
    stoppingNotifications = true;
    clearInterval(notificationTimer);
    stoppingCustomerHold = true;
    clearInterval(customerHoldTimer);
    stoppingDailyResume = true;
    clearInterval(dailyResumeTimer);
    stoppingAudit = true;
    clearInterval(auditTimer);
    stoppingPulse = true;
    clearInterval(pulseTimer);
    stoppingCampaigns = true;
    clearInterval(campaignTimer);
    runner.requestShutdown();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  const result = await runner.loop();
  stoppingResetCleanup=true;clearInterval(resetCleanupTimer);
  stoppingRetention=true;clearInterval(retentionTimer);
  if(result.reason!=="deadline_exceeded")await Promise.all([resetCleanupTask,retentionTask,shadowTask]);
  stoppingNotifications = true;
  clearInterval(notificationTimer);
  stoppingCustomerHold = true;
  clearInterval(customerHoldTimer);
  stoppingDailyResume = true;
  clearInterval(dailyResumeTimer);
  stoppingAudit = true;
  clearInterval(auditTimer);
  stoppingPulse = true;
  clearInterval(pulseTimer);
  stoppingCampaigns = true;
  clearInterval(campaignTimer);
  if (result.reason === "deadline_exceeded") {
    process.exitCode = 1;
    // Force exit so OS stops heartbeats; jobs recover via lease expiry.
    process.exit(1);
  }
}

main().catch((error) => {
  console.error("[ai-worker] fatal", {
    errorCode: error instanceof Error ? error.name : "FATAL",
  });
  process.exit(1);
});
