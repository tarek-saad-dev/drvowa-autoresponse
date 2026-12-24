/**
 * Milestone 5/6 — weekly owner report (generation only, never sent).
 *
 * Pure builder: ranked knowledge gaps, recent complaint facts (M4),
 * knowledge expiring soon (M2), memory numbers, and a simple weekly
 * reflection (M6: this week vs last week — gap volume, dominant cause,
 * complaint trend — with deterministic next-action suggestions). The
 * service layer loads tenant data; nothing here sends a message.
 */

import {
  buildConsolidationReflection,
  type ConsolidationReflection,
} from "./memory-consolidation";
import {
  GAP_CAUSE_LABELS,
  GAP_EVENT_TYPE_LABELS,
  type GapCause,
  type GapCluster,
  type GapEventType,
} from "./knowledge-gap";

export type OwnerReportComplaint = {
  value: string;
  validFromUtc: Date;
  confidence: number;
};

export type OwnerReportExpiring = {
  title: string;
  reasons: string[];
  dueAtUtc: Date;
};

export type OwnerReportMemoryNumbers = {
  gapEventsThisWeek: number;
  gapEventsPreviousWeek: number;
  gapClusters: number;
  pendingDrafts: number;
  activeCustomerFacts: number | null;
  conversationMemories: number | null;
  knowledgeItemsActive: number;
  knowledgeItemsValidNow: number;
  knowledgeEmbeddings: number | null;
};

export type OwnerWeeklyReport = {
  generatedAtUtc: Date;
  weekStartUtc: Date;
  topGaps: Array<{
    representativeQuestion: string;
    volume: number;
    cause: GapCause;
    causeLabel: string;
    causeReason: string;
    priorityScore: number;
    eventTypeCounts: Partial<Record<GapEventType, number>>;
  }>;
  complaints: OwnerReportComplaint[];
  expiringSoon: OwnerReportExpiring[];
  memory: OwnerReportMemoryNumbers;
  /** M6 weekly reflection: measured deltas + deterministic suggestions. */
  reflection: {
    gapVolumeDelta: number;
    gapVolumeDeltaPct: number | null;
    dominantCause: GapCause | null;
    complaintCount: number;
    suggestions: string[];
  };
  /** Weekly memory-consolidation reflection; null when unavailable. */
  consolidation: ConsolidationReflection | null;
  /** Sections that could not be loaded (e.g. migration not applied). */
  unavailableSections: string[];
  markdown: string;
};

const CAUSE_SUGGESTIONS: Record<GapCause, string> = {
  MISSING: "أضف معلومة جديدة للأسئلة المتكررة الأعلى أولوية (المسودات جاهزة للاعتماد).",
  STALE: "راجع العروض/الأسعار القديمة وحدّثها أو أرشفها حتى لا تُقتبس.",
  PHRASING: "أضف أسماء بديلة (aliases) بصياغة العملاء للمعلومات الموجودة.",
  NOT_RETRIEVED: "المعلومة موجودة لكن الاسترجاع يفشل: راجع العناوين والأسماء البديلة.",
  OUT_OF_SCOPE: "أسئلة خارج النطاق: لا عمل معرفة مطلوبًا، راقب فقط.",
};

export function buildOwnerWeeklyReport(params: {
  now?: Date;
  clusters: GapCluster[];
  previousWeekClusters?: GapCluster[];
  complaints: OwnerReportComplaint[];
  expiringSoon: OwnerReportExpiring[];
  memory: OwnerReportMemoryNumbers;
  /** Fact closures this week (consolidation + extraction supersede). */
  consolidationClosures?: { closed: number; superseded: number } | null;
  unavailableSections?: string[];
  topGapLimit?: number;
}): OwnerWeeklyReport {
  const now = params.now ?? new Date();
  const weekStartUtc = new Date(now.getTime() - 7 * 86_400_000);
  const topGaps = params.clusters
    .slice(0, params.topGapLimit ?? 10)
    .map((cluster) => ({
      representativeQuestion: cluster.representativeQuestion,
      volume: cluster.volume,
      cause: cluster.cause,
      causeLabel: GAP_CAUSE_LABELS[cluster.cause],
      causeReason: cluster.causeReason,
      priorityScore: cluster.priorityScore,
      eventTypeCounts: cluster.eventTypeCounts,
    }));

  const causeVolume = new Map<GapCause, number>();
  for (const cluster of params.clusters) {
    causeVolume.set(
      cluster.cause,
      (causeVolume.get(cluster.cause) ?? 0) + cluster.volume,
    );
  }
  const dominantCause =
    [...causeVolume.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const thisWeek = params.memory.gapEventsThisWeek;
  const previousWeek = params.memory.gapEventsPreviousWeek;
  const gapVolumeDelta = thisWeek - previousWeek;
  const gapVolumeDeltaPct =
    previousWeek > 0
      ? Math.round((gapVolumeDelta / previousWeek) * 1000) / 10
      : null;

  const suggestions: string[] = [];
  if (dominantCause && params.clusters.length > 0) {
    suggestions.push(CAUSE_SUGGESTIONS[dominantCause]);
  }
  if (params.memory.pendingDrafts > 0) {
    suggestions.push(
      `راجع ${params.memory.pendingDrafts} مسودة معرفة معلقة واعتمد ما يصلح منها.`,
    );
  }
  if (params.expiringSoon.length > 0) {
    suggestions.push(
      `${params.expiringSoon.length} معلومة قاربت الانتهاء/المراجعة — جدّدها أو أرشفها قبل أن تختفي من الردود.`,
    );
  }
  if (params.complaints.length >= 3) {
    suggestions.push(
      "شكاوى متكررة هذا الأسبوع: راجع أسبابها في قسم الشكاوى قبل إضافة معرفة جديدة.",
    );
  }
  if (suggestions.length === 0) {
    suggestions.push("لا إجراء عاجلًا: الفجوات والشكاوى ضمن المعدل المعتاد.");
  }

  const unavailableSections = params.unavailableSections ?? [];
  const report: Omit<OwnerWeeklyReport, "markdown"> = {
    generatedAtUtc: now,
    weekStartUtc,
    topGaps,
    complaints: params.complaints,
    expiringSoon: params.expiringSoon,
    memory: params.memory,
    reflection: {
      gapVolumeDelta,
      gapVolumeDeltaPct,
      dominantCause,
      complaintCount: params.complaints.length,
      suggestions,
    },
    consolidation: params.consolidationClosures
      ? buildConsolidationReflection({
          closedThisWeek: params.consolidationClosures.closed,
          supersededThisWeek: params.consolidationClosures.superseded,
          activeFacts: params.memory.activeCustomerFacts,
        })
      : null,
    unavailableSections,
  };
  return { ...report, markdown: renderOwnerWeeklyReportMarkdown(report) };
}

function num(value: number | null): string {
  return value === null ? "غير متاح" : String(value);
}

export function renderOwnerWeeklyReportMarkdown(
  report: Omit<OwnerWeeklyReport, "markdown">,
): string {
  const lines: string[] = [
    "# تقرير المالك الأسبوعي — ذاكرة ومعرفة الموظف الذكي",
    "",
    `- الفترة: ${report.weekStartUtc.toISOString().slice(0, 10)} ← ${report.generatedAtUtc.toISOString().slice(0, 10)}`,
    "- توليد فقط: هذا التقرير لا يُرسل تلقائيًا لأي جهة.",
    "",
    "## فجوات المعرفة مرتبة بالأولوية (حجم × كلفة)",
    "",
  ];
  if (report.topGaps.length === 0) {
    lines.push("لا فجوات مسجلة هذا الأسبوع. 🎉", "");
  } else {
    lines.push(
      "| السؤال المتكرر | مرات | السبب المرجح | الأولوية |",
      "|---|---:|---|---:|",
      ...report.topGaps.map(
        (gap) =>
          `| ${gap.representativeQuestion.replace(/\|/g, "∣")} | ${gap.volume} | ${gap.causeLabel} | ${gap.priorityScore} |`,
      ),
      "",
    );
  }
  lines.push("## شكاوى حديثة من ذاكرة العملاء", "");
  if (report.complaints.length === 0) {
    lines.push("لا شكاوى مسجلة في ذاكرة العملاء هذا الأسبوع.", "");
  } else {
    lines.push(
      ...report.complaints.map(
        (complaint) =>
          `- (${complaint.validFromUtc.toISOString().slice(0, 10)}) ${complaint.value}`,
      ),
      "",
    );
  }
  lines.push("## معلومات قاربت الانتهاء أو المراجعة", "");
  if (report.expiringSoon.length === 0) {
    lines.push("لا معلومات قاربت الانتهاء خلال أسبوعين.", "");
  } else {
    lines.push(
      ...report.expiringSoon.map(
        (item) =>
          `- ${item.title} — ${item.reasons.join("، ")} (استحقاق ${item.dueAtUtc.toISOString().slice(0, 10)})`,
      ),
      "",
    );
  }
  const m = report.memory;
  lines.push(
    "## أرقام الذاكرة",
    "",
    `- أحداث فجوة هذا الأسبوع: ${m.gapEventsThisWeek} (الأسبوع السابق: ${m.gapEventsPreviousWeek})`,
    `- عناقيد أسئلة متكررة: ${m.gapClusters}، مسودات معلقة باعتمادك: ${m.pendingDrafts}`,
    `- حقائق عملاء نشطة: ${num(m.activeCustomerFacts)}، ملخصات محادثة: ${num(m.conversationMemories)}`,
    `- معلومات نشطة: ${m.knowledgeItemsActive} (سارية الآن: ${m.knowledgeItemsValidNow})، تضمينات مخزنة: ${num(m.knowledgeEmbeddings)}`,
    "",
    "## انعكاس الأسبوع",
    "",
    `- تغير حجم الفجوات: ${report.reflection.gapVolumeDelta >= 0 ? "+" : ""}${report.reflection.gapVolumeDelta}${report.reflection.gapVolumeDeltaPct === null ? "" : ` (${report.reflection.gapVolumeDeltaPct}%)`}`,
    `- السبب الغالب: ${report.reflection.dominantCause ? GAP_CAUSE_LABELS[report.reflection.dominantCause] : "—"}`,
    ...report.reflection.suggestions.map((suggestion) => `- اقتراح: ${suggestion}`),
    "",
  );
  lines.push("## انعكاس توحيد ذاكرة العملاء", "");
  if (report.consolidation) {
    lines.push(
      ...report.consolidation.lines.map((line) => `- ${line}`),
      "",
    );
  } else {
    lines.push("غير متاح حاليًا (قد تكون migration الذاكرة غير مطبقة).", "");
  }
  if (report.unavailableSections.length > 0) {
    lines.push(
      `> أقسام غير متاحة حاليًا (قد تكون migration غير مطبقة): ${report.unavailableSections.join("، ")}`,
      "",
    );
  }
  // Event-type legend keeps the report self-explanatory for the owner.
  lines.push(
    "<!-- أنواع أحداث الفجوة: "
      + Object.entries(GAP_EVENT_TYPE_LABELS)
        .map(([key, label]) => `${key}=${label}`)
        .join("، ")
      + " -->",
    "",
  );
  return lines.join("\n");
}

export function serializeOwnerWeeklyReport(report: OwnerWeeklyReport) {
  return {
    generatedAtUtc: report.generatedAtUtc.toISOString(),
    weekStartUtc: report.weekStartUtc.toISOString(),
    topGaps: report.topGaps,
    complaints: report.complaints.map((complaint) => ({
      value: complaint.value,
      validFromUtc: complaint.validFromUtc.toISOString(),
      confidence: complaint.confidence,
    })),
    expiringSoon: report.expiringSoon.map((item) => ({
      title: item.title,
      reasons: item.reasons,
      dueAtUtc: item.dueAtUtc.toISOString(),
    })),
    memory: report.memory,
    reflection: report.reflection,
    consolidation: report.consolidation,
    unavailableSections: report.unavailableSections,
    markdown: report.markdown,
  };
}
