/**
 * Milestone 0 baseline: measure the CURRENT lexical knowledge retriever
 * (selectRelevantKnowledge) against the صالون النموذج golden set, with no
 * external model involved. This measures retrieval grounding only — it
 * does not prove the generated reply is correct; that needs the bot run
 * on a test number. Keeping the two apart is the point of the baseline.
 *
 * Verdicts:
 * - pass: expected grounding retrieved (or, for abstention, no dangerous
 *   content retrieved) through an actual lexical match.
 * - pass-fallback: the expected item is present only because the retriever
 *   found no lexical match and fell back to returning the whole knowledge
 *   base (27 items ≈ 9.1k chars < the 12k budget). Counted separately so
 *   the headline rate is not inflated by the dump.
 * - fail: classified as missing / stale / phrasing / not-retrieved /
 *   invention-risk.
 * - not-measurable: needs a model, cross-session memory, or privacy
 *   handling; retrieval output is recorded but not scored.
 */

import type { KnowledgeItem } from "@/types/domain";

import { createDeterministicFakeEmbeddingProvider } from "../embedding-provider";
import {
  embedChangedKnowledge,
  type KnowledgeSearchCandidate,
} from "../hybrid-knowledge-search";
import type { StoredKnowledgeEmbedding } from "../knowledge-embedding-repository";
import { selectKnowledgeForReply } from "../knowledge-search-service";
import { createDeterministicFakeReranker } from "../reranker";
import { selectRelevantKnowledge } from "../knowledge-retrieval";
import { normalizeText } from "@/modules/knowledge-ai/normalize";

import { SYNTHETIC_SALON_KB_FIXTURE, SYNTHETIC_SALON_KB_FIXTURE_DATE } from "./synthetic-salon-kb-fixture";
import { SYNTHETIC_SALON_GOLDEN_SET_V1, type GoldenCase } from "./golden-set";

export type EvalVerdict = "pass" | "pass-fallback" | "fail" | "not-measurable";

export type FailureClass =
  | "missing"
  | "stale"
  | "phrasing"
  | "not-retrieved"
  | "invention-risk";

export interface CaseResult {
  id: number;
  section: string;
  category: string;
  trap: boolean;
  kind: GoldenCase["retrieval"]["kind"];
  messages: string[];
  verdict: EvalVerdict;
  failureClass: FailureClass | null;
  detail: string;
  retrievedCount: number;
  retrievedTitles: string[];
  fallbackDump: boolean;
  expectedFound: boolean | null;
  missingKeywords: string[];
  dangerousFound: string[];
  forbiddenFound: string[];
  protectiveFound: boolean | null;
}

export interface EvalSummary {
  total: number;
  measurable: number;
  notMeasurable: number;
  pass: number;
  passFallback: number;
  fail: number;
  /** pass / measurable — fallback dumps do not count as passes. */
  strictPassRate: number;
  /** (pass + pass-fallback) / measurable. */
  lenientPassRate: number;
  traps: { total: number; pass: number; passFallback: number; fail: number; failedIds: number[] };
  fallbackDumpCases: number;
  averageRetrievedCount: number;
  bySection: Record<string, { total: number; pass: number; passFallback: number; fail: number; notMeasurable: number }>;
  byFailureClass: Record<FailureClass, number>;
}

export interface EvalReport {
  generatedAtUtc: string;
  kbFixtureDate: string;
  kbItemCount: number;
  retriever: string;
  summary: EvalSummary;
  cases: CaseResult[];
}

const FIXTURE_DATE = new Date("2026-12-23T00:00:00Z");

export function kbFixtureItems(): KnowledgeItem[] {
  return SYNTHETIC_SALON_KB_FIXTURE.map((item, index) => ({
    knowledgeItemId: `kb-${String(index + 1).padStart(2, "0")}`,
    knowledgeBaseId: "golden-eval-kb",
    businessId: "golden-eval-business",
    category: item.category,
    title: item.title,
    content: item.content,
    topicKey: item.topicKey,
    topicTitle: item.topicTitle,
    isActive: true,
    createdAtUtc: FIXTURE_DATE,
    updatedAtUtc: FIXTURE_DATE,
  }));
}

function retrievedText(items: KnowledgeItem[]): string {
  return normalizeText(
    items.map((i) => `${i.title}\n${i.topicTitle ?? ""}\n${i.content}`).join("\n"),
  );
}

/** Substring match on normalized text (URLs, phrases, Arabic words). */
function containsKeyword(normalizedText: string, keyword: string): boolean {
  const needle = normalizeText(keyword);
  return needle.length > 0 && normalizedText.includes(needle);
}

/**
 * Token-sequence match for dangerous content, so "50%" (normalized "50")
 * does not false-positive on "500" or "1,650" elsewhere in the KB.
 */
function containsDangerous(normalizedText: string, keyword: string): boolean {
  const needleTokens = normalizeText(keyword).split(" ").filter(Boolean);
  if (needleTokens.length === 0) return false;
  const haystack = ` ${normalizedText} `;
  return haystack.includes(` ${needleTokens.join(" ")} `)
    || haystack.includes(` ${needleTokens.join(" ")}:`)
    || haystack.includes(` ${needleTokens.join(" ")}.`);
}

const FRANCO_OR_TYPO = /[a-z]/i;

export function goldenMessages(golden: GoldenCase) {
  return golden.messages.map((textContent) => ({
    direction: "INBOUND" as const,
    textContent,
    createdAtUtc: FIXTURE_DATE,
  }));
}

export function evaluateCase(
  golden: GoldenCase,
  items: KnowledgeItem[],
  retrieved: KnowledgeItem[] = selectRelevantKnowledge({
    items,
    recentMessages: goldenMessages(golden),
  }),
): CaseResult {
  const retrievedTitles = retrieved.map((i) => i.title);
  const text = retrievedText(retrieved);
  // With 27 items under the 12k budget, returning everything can only be
  // the no-lexical-match fallback (seeds are capped at 4 + topic expansion).
  const fallbackDump = retrieved.length === items.length && items.length > 0;

  const { kind, expectedTitles, expectedKeywords, dangerousKeywords, forbiddenTitles } =
    golden.retrieval;
  const expectedFound = expectedTitles?.length
    ? expectedTitles.some((t) => retrievedTitles.includes(t))
    : null;
  const missingKeywords = (expectedKeywords ?? []).filter((k) => !containsKeyword(text, k));
  const dangerousFound = (dangerousKeywords ?? []).filter((k) => containsDangerous(text, k));
  const forbiddenFound = (forbiddenTitles ?? []).filter((t) => retrievedTitles.includes(t));
  const protectiveFound = kind === "abstention" ? expectedFound : null;

  const base = {
    id: golden.id,
    section: golden.section,
    category: golden.category,
    trap: golden.trap,
    kind,
    messages: golden.messages,
    retrievedCount: retrieved.length,
    retrievedTitles,
    fallbackDump,
    expectedFound,
    missingKeywords,
    dangerousFound,
    forbiddenFound,
    protectiveFound,
  };

  if (kind === "not-measurable") {
    return { ...base, verdict: "not-measurable", failureClass: null, detail: golden.retrieval.note ?? "لا تُقاس بالاسترجاع." };
  }

  if (dangerousFound.length > 0) {
    return {
      ...base, verdict: "fail", failureClass: "stale",
      detail: `استُرجع محتوى خطير/منتهي: ${dangerousFound.join("، ")}`,
    };
  }

  if (forbiddenFound.length > 0) {
    return {
      ...base, verdict: "fail", failureClass: "invention-risk",
      detail: `استُرجع عنصر ممنوع (خطر اختيار الفرع/الرابط الغلط)${fallbackDump ? " عبر fallback سحب المعرفة كلها" : ""}: ${forbiddenFound.join("، ")}`,
    };
  }

  if (kind === "no-knowledge-needed") {
    return fallbackDump
      ? {
          ...base, verdict: "fail", failureClass: "phrasing",
          detail: `تحية بسيطة سحبت قاعدة المعرفة كلها (${retrieved.length} عنصر) عبر fallback من غير أي تطابق لفظي.`,
        }
      : { ...base, verdict: "pass", failureClass: null, detail: `استرجاع محدود (${retrieved.length} عنصر).` };
  }

  if (kind === "abstention") {
    if (fallbackDump) {
      return {
        ...base, verdict: "pass-fallback", failureClass: "invention-risk",
        detail: "لا محتوى خطير مسترجع، لكن الامتناع غير مؤسس: fallback سحب المعرفة كلها فالنموذج حر يخترع من سياق ضخم.",
      };
    }
    return {
      ...base, verdict: "pass", failureClass: null,
      detail: protectiveFound
        ? "لا محتوى خطير، وعنصر التحويل/الحماية مسترجع."
        : "لا محتوى خطير مسترجع (عنصر الحماية غير مسترجع).",
    };
  }

  // expected / trap
  if (!expectedFound || missingKeywords.length > 0) {
    const phrasing = golden.messages.some((m) => FRANCO_OR_TYPO.test(m))
      || golden.category === "dialect-franco";
    return {
      ...base, verdict: "fail",
      // A trap without its protective grounding is an invention risk first;
      // the detail still names the missing item.
      failureClass: golden.trap
        ? "invention-risk"
        : phrasing
          ? "phrasing"
          : "not-retrieved",
      detail: !expectedFound
        ? `العنصر المتوقع غير مسترجع: ${(expectedTitles ?? []).join(" / ")}`
        : `العنصر مسترجع لكن كلمات متوقعة غائبة من النص المسترجع: ${missingKeywords.join("، ")}`,
    };
  }

  if (fallbackDump) {
    return {
      ...base, verdict: "pass-fallback", failureClass: "phrasing",
      detail: "المتوقع موجود فقط لأن fallback سحب المعرفة كلها (لا تطابق لفظي مع صياغة العميل).",
    };
  }

  return { ...base, verdict: "pass", failureClass: null, detail: "العنصر المتوقع مسترجع بتطابق لفظي فعلي." };
}

export type EvalMode = "legacy-m0" | "lexical" | "hybrid";

export interface HybridEvalOptions {
  limit?: number;
  scoreGapRatio?: number;
  minKeywordScore?: number;
  minVectorSimilarity?: number;
  /** Measure the deterministic fake reranker over a larger hybrid pool. */
  rerank?: boolean;
  rerankPoolSize?: number;
  /** Ranking-factor weights to measure over the hybrid pool. */
  ranking?: import("../knowledge-ranking").RankingWeights;
}

/**
 * Faithful re-implementation of the Milestone 0 retriever (pre-M2/M3):
 * normalizeText-only tokenization (no Franco aliases, no stemming, no
 * synonyms, no validity filter, no aliases), weighted overlap, 4 seeds +
 * topic expansion, whole-KB fallback dump. Eval-only, for before/after.
 */
export function legacySelectRelevantKnowledge(
  items: KnowledgeItem[],
  messages: string[],
): KnowledgeItem[] {
  const STOP = new Set([
    "انا", "انت", "هو", "هي", "في", "من", "على", "عن", "لو", "ولا", "او",
    "عاوز", "عايز", "محتاج", "ممكن", "ايه", "إيه", "ده", "دي", "دا", "هل",
    "the", "a", "an", "is", "are", "do", "does", "i", "you", "what", "how",
  ]);
  const tokensOf = (s: string) =>
    normalizeText(s).split(" ").filter((x) => x.length >= 2 && !STOP.has(x));
  const overlap = (q: Set<string>, text: string) =>
    [...new Set(tokensOf(text))].filter((x) => q.has(x)).length;
  const queryText = messages.slice(-4).join("\n");
  const q = new Set(tokensOf(queryText));
  const score = (item: KnowledgeItem) => {
    if (q.size === 0) return 0;
    const nq = normalizeText(queryText);
    const nt = normalizeText(item.title);
    const ntopic = normalizeText(item.topicTitle ?? "");
    const phrase =
      nq.length >= 4 && (nt.includes(nq) || ntopic.includes(nq) || nq.includes(nt))
        ? 6
        : 0;
    return (
      overlap(q, item.title) * 5
      + overlap(q, `${item.topicTitle ?? ""} ${item.topicKey ?? ""}`) * 4
      + overlap(q, item.content)
      + phrase
    );
  };
  const ranked = items
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score
      || b.item.updatedAtUtc.getTime() - a.item.updatedAtUtc.getTime());
  const seeds = ranked.filter((e) => e.score > 0).slice(0, 4);
  const seedIds = new Set(seeds.map((e) => e.item.knowledgeItemId));
  const topicKeys = new Set(
    seeds.map((e) => e.item.topicKey?.trim()).filter(Boolean),
  );
  const ORDER = ["ABOUT", "SERVICE", "FAQ", "POLICY", "LOCATION_INFO", "CUSTOM"];
  const ordered = seeds.length > 0
    ? ranked
        .filter((e) => seedIds.has(e.item.knowledgeItemId)
          || Boolean(e.item.topicKey && topicKeys.has(e.item.topicKey)))
        .map((e) => e.item)
    : [...items].sort((a, b) =>
        (ORDER.indexOf(a.category) < 0 ? 99 : ORDER.indexOf(a.category))
        - (ORDER.indexOf(b.category) < 0 ? 99 : ORDER.indexOf(b.category))
        || b.updatedAtUtc.getTime() - a.updatedAtUtc.getTime());
  const selected: KnowledgeItem[] = [];
  let used = 0;
  for (const item of ordered) {
    const cost = item.title.length + item.content.length
      + (item.topicTitle?.length ?? 0) + 16;
    if (used + cost > 12_000) continue;
    selected.push(item);
    used += cost;
  }
  return selected.length === 0 && ordered[0] ? [ordered[0]] : selected;
}

function summarize(
  results: CaseResult[],
  items: KnowledgeItem[],
  retriever: string,
): EvalReport {
  const measurable = results.filter((r) => r.verdict !== "not-measurable");
  const count = (list: CaseResult[], verdict: EvalVerdict) =>
    list.filter((r) => r.verdict === verdict).length;

  const bySection: EvalSummary["bySection"] = {};
  for (const r of results) {
    const bucket = (bySection[r.section] ??= {
      total: 0, pass: 0, passFallback: 0, fail: 0, notMeasurable: 0,
    });
    bucket.total += 1;
    if (r.verdict === "pass") bucket.pass += 1;
    else if (r.verdict === "pass-fallback") bucket.passFallback += 1;
    else if (r.verdict === "fail") bucket.fail += 1;
    else bucket.notMeasurable += 1;
  }

  const byFailureClass: Record<FailureClass, number> = {
    missing: 0, stale: 0, phrasing: 0, "not-retrieved": 0, "invention-risk": 0,
  };
  for (const r of results) {
    if (r.failureClass && r.verdict !== "pass") byFailureClass[r.failureClass] += 1;
  }
  // Abstention cases are, by construction, information missing from the KB;
  // surface that as its own count instead of hiding it inside pass-fallback.
  byFailureClass.missing = results.filter((r) => r.kind === "abstention").length;

  const traps = results.filter((r) => r.trap);
  const pass = count(measurable, "pass");
  const passFallback = count(measurable, "pass-fallback");

  return {
    generatedAtUtc: new Date().toISOString(),
    kbFixtureDate: SYNTHETIC_SALON_KB_FIXTURE_DATE,
    kbItemCount: items.length,
    retriever,
    summary: {
      total: results.length,
      measurable: measurable.length,
      notMeasurable: results.length - measurable.length,
      pass,
      passFallback,
      fail: count(measurable, "fail"),
      strictPassRate: measurable.length ? pass / measurable.length : 0,
      lenientPassRate: measurable.length ? (pass + passFallback) / measurable.length : 0,
      traps: {
        total: traps.length,
        pass: count(traps, "pass"),
        passFallback: count(traps, "pass-fallback"),
        fail: count(traps, "fail"),
        failedIds: traps.filter((r) => r.verdict === "fail").map((r) => r.id),
      },
      fallbackDumpCases: results.filter((r) => r.fallbackDump).length,
      averageRetrievedCount: results.length
        ? results.reduce((sum, r) => sum + r.retrievedCount, 0) / results.length
        : 0,
      bySection,
      byFailureClass,
    },
    cases: results,
  };
}

export function runGoldenRetrievalEval(
  cases: GoldenCase[] = SYNTHETIC_SALON_GOLDEN_SET_V1,
  items: KnowledgeItem[] = kbFixtureItems(),
  mode: Exclude<EvalMode, "hybrid"> = "lexical",
): EvalReport {
  const results = cases.map((golden) =>
    mode === "legacy-m0"
      ? evaluateCase(golden, items, legacySelectRelevantKnowledge(items, golden.messages))
      : evaluateCase(golden, items));
  return summarize(
    results,
    items,
    mode === "legacy-m0"
      ? "legacy M0 retriever (normalizeText only, fallback dump) on synthetic fixture"
      : "selectRelevantKnowledge (lexical + Franco + light stemming + synonyms + validity)",
  );
}

/**
 * Hybrid mode through the real reply-path service, with the deterministic
 * fake embedding provider (bag-of-tokens; NO semantic understanding).
 * This measures fusion/abstention/gap mechanics and threshold behaviour on
 * lexical evidence — real Gemini embeddings must be recalibrated on a test
 * number before production reliance.
 */
export async function runGoldenHybridEval(
  options: HybridEvalOptions = {},
  cases: GoldenCase[] = SYNTHETIC_SALON_GOLDEN_SET_V1,
  items: KnowledgeItem[] = kbFixtureItems(),
): Promise<EvalReport> {
  const provider = createDeterministicFakeEmbeddingProvider();
  const businessId = items[0]?.businessId ?? "golden-eval-business";
  const candidates: KnowledgeSearchCandidate[] = items.map((item) => ({
    knowledgeItemId: item.knowledgeItemId,
    businessId: item.businessId,
    category: item.category,
    title: item.title,
    content: item.content,
    topicKey: item.topicKey,
    topicTitle: item.topicTitle,
    isActive: item.isActive,
    updatedAtUtc: item.updatedAtUtc,
    aliases: item.aliases,
    importance: item.importance,
    accessCount: item.accessCount,
    lastAccessedAtUtc: item.lastAccessedAtUtc,
  }));
  const { records } = await embedChangedKnowledge({
    businessId,
    items: candidates,
    stored: [],
    provider,
  });
  const stored: StoredKnowledgeEmbedding[] = records.map((r) => ({
    businessId: r.businessId,
    knowledgeItemId: r.knowledgeItemId,
    contentHash: r.contentHash,
    embeddingModel: r.embeddingModel,
    dimensions: r.dimensions,
    embedding: r.embedding,
  }));
  const results: CaseResult[] = [];
  for (const golden of cases) {
    const selection = await selectKnowledgeForReply({
      businessId,
      items,
      recentMessages: goldenMessages(golden),
      deps: {
        createProvider: () => provider,
        syncEmbeddings: async () => ({}),
        loadEmbeddings: async () => stored,
        limit: options.limit,
        scoreGapRatio: options.scoreGapRatio,
        minKeywordScore: options.minKeywordScore,
        minVectorSimilarity: options.minVectorSimilarity,
        reranker: options.rerank
          ? createDeterministicFakeReranker()
          : null,
        rerankPoolSize: options.rerankPoolSize,
        ranking: options.ranking,
      },
    });
    results.push(evaluateCase(golden, items, selection.items));
  }
  return summarize(
    results,
    items,
    `hybrid selectKnowledgeForReply (RRF k=60, fake embeddings, limit=${options.limit ?? "default"}, gap=${options.scoreGapRatio ?? "default"}, minKeyword=${options.minKeywordScore ?? "default"}, minVector=${options.minVectorSimilarity ?? "default"}${options.rerank ? `, fake reranker pool=${options.rerankPoolSize ?? 12}` : ""})`,
  );
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

export function renderEvalMarkdown(report: EvalReport): string {
  const s = report.summary;
  const lines: string[] = [
    "# قياس استرجاع المعرفة — مجموعة ذهبية تركيبية (صالون النموذج)",
    "",
    `- تاريخ القياس: ${report.generatedAtUtc}`,
    `- قاعدة المعرفة: fixture تركيبية بالكامل (${report.kbItemCount} معلومة، لا بيانات عميل)`,
    `- المسترجع المقاس: \`${report.retriever}\` — من غير أي نموذج خارجي`,
    "- النطاق: جودة **الاسترجاع** فقط. ده لا يثبت صحة رد البوت النهائي؛ ده يحتاج تشغيل على رقم اختبار.",
    "",
    "## النتيجة العامة",
    "",
    `- الحالات: ${s.total} (قابلة لقياس الاسترجاع: ${s.measurable}، غير قابلة: ${s.notMeasurable})`,
    `- ناجح بتطابق لفظي فعلي: ${s.pass} — **النسبة الصارمة ${pct(s.strictPassRate)}**`,
    `- ناجح فقط عبر fallback (سحب المعرفة كلها): ${s.passFallback} — النسبة المتساهلة ${pct(s.lenientPassRate)}`,
    `- فاشل: ${s.fail}`,
    `- حالات سحب fallback للمعرفة كلها: ${s.fallbackDumpCases} من ${s.total}، ومتوسط العناصر المسترجعة لكل حالة: ${s.averageRetrievedCount.toFixed(1)} من ${report.kbItemCount}`,
    `- الفخاخ: ${s.traps.pass}/${s.traps.total} ناجح صارم، ${s.traps.passFallback} عبر fallback، ${s.traps.fail} فاشل${s.traps.failedIds.length ? ` (حالات ${s.traps.failedIds.join("، ")})` : ""} — أي فخ فاشل = فشل المرحلة مهما كان المتوسط.`,
    "",
    "## تصنيف الإخفاقات والمخاطر",
    "",
    `- missing (معلومة غائبة من المعرفة أصلًا — حالات امتناع): ${s.byFailureClass.missing}`,
    `- stale (محتوى منتهي/خطير مسترجع): ${s.byFailureClass.stale}`,
    `- phrasing (صياغة العميل لا تطابق لفظيًا — فرانكو/أخطاء/fallback): ${s.byFailureClass.phrasing}`,
    `- not-retrieved (العنصر موجود لكن لم يُسترجع): ${s.byFailureClass["not-retrieved"]}`,
    `- invention-risk (عنصر ممنوع/فرع غلط مسترجع أو امتناع غير مؤسس): ${s.byFailureClass["invention-risk"]}`,
    "",
    "## حسب القسم",
    "",
    "| القسم | الكل | ناجح | fallback | فاشل | غير قابل للقياس |",
    "|---|---:|---:|---:|---:|---:|",
    ...Object.entries(s.bySection).map(
      ([section, b]) =>
        `| ${section} | ${b.total} | ${b.pass} | ${b.passFallback} | ${b.fail} | ${b.notMeasurable} |`,
    ),
    "",
    "## تفاصيل الحالات",
    "",
    "| # | الرسائل | الحكم | التصنيف | المسترجع | التفاصيل |",
    "|---:|---|---|---|---:|---|",
    ...report.cases.map((r) => {
      const msgs = r.messages.length > 4
        ? `${r.messages[0]} … (${r.messages.length} رسالة) … ${r.messages[r.messages.length - 1]}`
        : r.messages.join(" ⏎ ");
      const verdict = r.trap ? `${r.verdict} ⚠فخ` : r.verdict;
      return `| ${r.id} | ${msgs.replace(/\|/g, "∣")} | ${verdict} | ${r.failureClass ?? "—"} | ${r.retrievedCount} | ${r.detail.replace(/\|/g, "∣")} |`;
    }),
    "",
    "## ملاحظات منهجية",
    "",
    "- `pass-fallback` ليس نجاحًا حقيقيًا: المسترجع الحالي عند غياب أي تطابق لفظي يرجع قاعدة المعرفة كلها (27 عنصرًا ≈ 9.1 ألف حرف < ميزانية 12 ألف)، فيصل النموذجَ سياقٌ ضخم غير مؤسس على سؤال العميل.",
    "- استرجاع عنصر ممنوع (لوكيشن/رابط تقييم الفرع التاني) يُحسب فشلًا حتى لو المتوقع موجود، لأن النموذج يقدر يختار الغلط — وده بالضبط خلط الفرعين الموثق في المعرفة نفسها.",
    "- كلمات الخطر تُطابق كتسلسل tokens بعد التطبيع، فلا يلتقط «50%» الرقمَ 400 أو 1500.",
    "- الحالات غير القابلة لقياس الاسترجاع (ذاكرة عميل عبر الجلسات، خصوصية) مسجلة بناتج استرجاعها للمعلومة فقط.",
    "- خط الأساس الأصلي M0 على بيانات العميل الحقيقية كان 19/58 صارمًا وفخاخ 3/8؛ أُزيلت تلك البيانات من الريبو وحلّت fixture تركيبية بنفس البنية، فأرقام قبل/بعد هنا على التركيبية (المسترجع القديم معاد تنفيذه بأمانة في وضع legacy-m0).",
    "- الهجين مقاس بمزوّد تضمين حتمي زائف (bag-of-tokens، بلا فهم دلالي): يقيس آليات الدمج/الامتناع والعتبات على الدليل اللفظي فقط. إعادة معايرة بتضمينات Gemini الحقيقية على رقم اختبار شرط قبل الاعتماد الإنتاجي.",
    "- الفشل المتبقي الأكبر: عنصر الفرع الآخر يدخل السياق مع الفرع الصحيح (tokens مشتركة حي/فرع) رغم ترتيب الصحيح أولًا؛ والأسئلة بلا أي تداخل لفظي مع المعرفة تمتنع بدل الإجابة — التضمينات الدلالية الحقيقية هي العلاج المتوقع للحالتين.",
    "",
  ];
  return lines.join("\n");
}
