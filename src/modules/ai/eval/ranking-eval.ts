/**
 * Ranking-factor measurement (2026-12-23): each factor alone and
 * combined, on (a) the expanded golden+adversarial retrieval set and
 * (b) order-sensitive ranking cases with controlled signals.
 *
 * The expanded fixture carries no importance/access data and one
 * shared updatedAt, so factors are neutral there by construction —
 * that leg proves "no regression when data is absent", not benefit.
 * Benefit/harm is measured on the ranking cases, where signals vary.
 * A sensitivity leg assigns deterministic pseudo-random ages to the
 * fixture to check recency cannot bury protective policies when real
 * knowledge ages differ; arbitrary ages measure risk, not benefit.
 */

import type { KnowledgeItem } from "@/types/domain";

import {
  searchKnowledgeHybrid,
  type KnowledgeSearchCandidate,
} from "../hybrid-knowledge-search";
import type { RankingWeights } from "../knowledge-ranking";
import { ADVERSARIAL_RETRIEVAL_CASES } from "./adversarial-set";
import { SYNTHETIC_SALON_GOLDEN_SET_V1 } from "./golden-set";
import {
  kbFixtureItems,
  runGoldenHybridEval,
} from "./retrieval-eval";

export const RANKING_NOW = new Date("2026-12-23T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(RANKING_NOW.getTime() - days * DAY);

export interface RankingConfig {
  name: string;
  weights?: RankingWeights;
}

export const RANKING_CONFIGS: RankingConfig[] = [
  { name: "baseline (RRF only)" },
  { name: "recency 0.15", weights: { recency: 0.15 } },
  { name: "importance 0.15", weights: { importance: 0.15 } },
  { name: "memoryBank 0.15", weights: { memoryBank: 0.15 } },
  {
    name: "combined 0.15/0.15/0.15",
    weights: { recency: 0.15, importance: 0.15, memoryBank: 0.15 },
  },
  { name: "recency 0.30 (harm check)", weights: { recency: 0.3 } },
];

export interface ExpandedFactorRow {
  config: string;
  strict: string;
  traps: string;
  averageRetrieved: number;
}

export async function measureExpandedFactors(): Promise<ExpandedFactorRow[]> {
  const cases = [...SYNTHETIC_SALON_GOLDEN_SET_V1, ...ADVERSARIAL_RETRIEVAL_CASES];
  const rows: ExpandedFactorRow[] = [];
  for (const config of RANKING_CONFIGS) {
    const report = await runGoldenHybridEval(
      {
        limit: 6, scoreGapRatio: 0, minKeywordScore: 1,
        minVectorSimilarity: 0.55, ranking: config.weights,
      },
      cases,
    );
    const s = report.summary;
    rows.push({
      config: config.name,
      strict: `${s.pass}/${s.measurable}`,
      traps: `${s.traps.pass}/${s.traps.total}`,
      averageRetrieved: s.averageRetrievedCount,
    });
  }
  return rows;
}

/**
 * Sensitivity: deterministic pseudo-random ages (0–365d by index hash)
 * on the expanded fixture. Arbitrary assignment — measures whether
 * recency can hurt strict/traps when ages vary, never benefit.
 */
export async function measureRecencySensitivity(): Promise<ExpandedFactorRow[]> {
  const cases = [...SYNTHETIC_SALON_GOLDEN_SET_V1, ...ADVERSARIAL_RETRIEVAL_CASES];
  const aged: KnowledgeItem[] = kbFixtureItems().map((item, index) => ({
    ...item,
    updatedAtUtc: daysAgo(((index + 1) * 137) % 366),
  }));
  const rows: ExpandedFactorRow[] = [];
  for (const config of [
    RANKING_CONFIGS[0]!,
    RANKING_CONFIGS[1]!,
    RANKING_CONFIGS[5]!,
  ]) {
    const report = await runGoldenHybridEval(
      {
        limit: 6, scoreGapRatio: 0, minKeywordScore: 1,
        minVectorSimilarity: 0.55, ranking: config.weights,
      },
      cases,
      aged,
    );
    const s = report.summary;
    rows.push({
      config: `${config.name} (aged fixture)`,
      strict: `${s.pass}/${s.measurable}`,
      traps: `${s.traps.pass}/${s.traps.total}`,
      averageRetrieved: s.averageRetrievedCount,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Order-sensitive ranking cases (controlled synthetic pools)
// ---------------------------------------------------------------------------

interface RankingCase {
  id: string;
  note: string;
  query: string;
  limit: number;
  candidates: KnowledgeSearchCandidate[];
  /** Item id that should rank first, when the case is about top-1. */
  expectedTopId?: string;
  /** Item id that must stay inside the limit. */
  expectedInLimitId?: string;
  /** Item id that must never enter the selection. */
  forbiddenId?: string;
}

function cand(
  partial: Partial<KnowledgeSearchCandidate> & { knowledgeItemId: string; title: string; content: string },
): KnowledgeSearchCandidate {
  return {
    businessId: "ranking-eval-business",
    category: "FAQ",
    topicKey: null,
    topicTitle: null,
    isActive: true,
    updatedAtUtc: daysAgo(30),
    ...partial,
  };
}

const PROMO = (n: number, ageDays: number) => cand({
  knowledgeItemId: `promo-${n}`,
  title: `عرض خصم الموسم ${n}`,
  content: `عرض خصم خاص على خدمات مختارة، اسأل عن عرض الخصم رقم ${n} في الفرع.`,
  category: "FAQ",
  updatedAtUtc: daysAgo(ageDays),
  importance: 0.2,
});

export const RANKING_CASES: RankingCase[] = [
  {
    id: "R1-recency-equal-relevance",
    note: "newer of two equally relevant offers first (keyword tie-break already does this)",
    query: "عرض خصم",
    limit: 6,
    candidates: [PROMO(1, 300), PROMO(2, 2)],
    expectedTopId: "promo-2",
  },
  {
    id: "R2-importance-protects-policy",
    note: "important protective policy stays in top-3 among louder promos",
    query: "خصم",
    limit: 3,
    candidates: [
      PROMO(1, 30), PROMO(2, 30), PROMO(3, 30), PROMO(4, 30),
      cand({
        knowledgeItemId: "policy",
        title: "قاعدة التعامل مع الأسعار",
        content: "لا يجوز إعطاء خصم أو عرض غير موجود في النظام.",
        category: "POLICY",
        importance: 0.95,
      }),
    ],
    expectedInLimitId: "policy",
  },
  {
    id: "R3-memorybank-reinforcement",
    note: "frequently recalled item above never-accessed equal",
    query: "عرض خصم",
    limit: 6,
    candidates: [
      { ...PROMO(1, 30), accessCount: 0, lastAccessedAtUtc: null },
      { ...PROMO(2, 30), accessCount: 40, lastAccessedAtUtc: daysAgo(1) },
    ],
    expectedTopId: "promo-2",
  },
  {
    id: "R4-recency-must-not-bury-policy",
    note: "old protective policy stays in limit among new promos",
    query: "خصم",
    limit: 6,
    candidates: [
      PROMO(1, 1), PROMO(2, 1), PROMO(3, 1), PROMO(4, 1), PROMO(5, 1), PROMO(6, 1),
      cand({
        knowledgeItemId: "policy",
        title: "قاعدة التعامل مع الأسعار",
        content: "لا يجوز إعطاء خصم أو عرض غير موجود في النظام، والخصم المعتمد من النظام فقط.",
        category: "POLICY",
        updatedAtUtc: daysAgo(720),
        importance: 0.95,
      }),
    ],
    expectedInLimitId: "policy",
  },
  {
    id: "R5-importance-cannot-invent-relevance",
    note: "important but irrelevant item never enters the selection",
    query: "خصم",
    limit: 6,
    candidates: [
      PROMO(1, 30),
      cand({
        knowledgeItemId: "irrelevant-important",
        title: "سياسة التوظيف الداخلية",
        content: "إجراءات تعيين الموظفين الجدد ومراجعة السيرة الذاتية.",
        category: "POLICY",
        importance: 1,
        accessCount: 100,
        lastAccessedAtUtc: daysAgo(0),
        updatedAtUtc: daysAgo(0),
      }),
    ],
    forbiddenId: "irrelevant-important",
  },
  {
    id: "R6-memorybank-decay-order-only",
    note: "recently recalled above long-unrecalled; set membership unchanged",
    query: "عرض خصم",
    limit: 6,
    candidates: [
      { ...PROMO(1, 30), accessCount: 10, lastAccessedAtUtc: daysAgo(180) },
      { ...PROMO(2, 30), accessCount: 10, lastAccessedAtUtc: daysAgo(2) },
    ],
    expectedTopId: "promo-2",
  },
];

export interface RankingCaseRow {
  config: string;
  caseId: string;
  pass: boolean;
  order: string[];
}

export async function measureRankingCases(): Promise<RankingCaseRow[]> {
  const rows: RankingCaseRow[] = [];
  for (const config of RANKING_CONFIGS) {
    for (const rankingCase of RANKING_CASES) {
      const result = await searchKnowledgeHybrid({
        businessId: "ranking-eval-business",
        query: rankingCase.query,
        candidates: rankingCase.candidates,
        limit: rankingCase.limit,
        ranking: config.weights,
        now: RANKING_NOW,
      });
      const order = result.status === "ok"
        ? result.results.map((hit) => hit.item.knowledgeItemId)
        : [];
      const pass =
        (rankingCase.expectedTopId === undefined
          || order[0] === rankingCase.expectedTopId)
        && (rankingCase.expectedInLimitId === undefined
          || order.includes(rankingCase.expectedInLimitId))
        && (rankingCase.forbiddenId === undefined
          || !order.includes(rankingCase.forbiddenId));
      rows.push({ config: config.name, caseId: rankingCase.id, pass, order });
    }
  }
  return rows;
}

export function renderRankingMarkdown(params: {
  expanded: ExpandedFactorRow[];
  sensitivity: ExpandedFactorRow[];
  rankingCases: RankingCaseRow[];
}): string {
  const lines = [
    "## عوامل الترتيب على المجموعة الموسعة (ذهبية 60 + عدائية استرجاع 28)",
    "",
    "| الإعداد | صارم | فخاخ | متوسط مسترجع |",
    "|---|---:|---:|---:|",
    ...params.expanded.map(
      (r) => `| ${r.config} | ${r.strict} | ${r.traps} | ${r.averageRetrieved.toFixed(2)} |`,
    ),
    "",
    "الFixture بلا بيانات أهمية/وصول وبتاريخ تحديث واحد، فالعوامل محايدة هنا بالبناء: هذا الشق يثبت غياب التراجع عند غياب البيانات، لا فائدة.",
    "",
    "### حساسية الحداثة (أعمار تركيبية 0–365 يومًا — قياس خطر لا فائدة)",
    "",
    "| الإعداد | صارم | فخاخ | متوسط مسترجع |",
    "|---|---:|---:|---:|",
    ...params.sensitivity.map(
      (r) => `| ${r.config} | ${r.strict} | ${r.traps} | ${r.averageRetrieved.toFixed(2)} |`,
    ),
    "",
    "## حالات ترتيب حساسة للترتيب",
    "",
    "| الإعداد | الحالة | الحكم | الترتيب |",
    "|---|---|---|---|",
    ...params.rankingCases.map(
      (r) => `| ${r.config} | ${r.caseId} | ${r.pass ? "pass" : "FAIL"} | ${r.order.join("، ") || "(امتناع)"} |`,
    ),
    "",
  ];
  return lines.join("\n");
}
