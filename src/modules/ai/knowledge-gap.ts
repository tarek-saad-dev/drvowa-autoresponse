/**
 * Milestone 5 — knowledge-gap detection, clustering and draft proposals
 * (pure logic, no DB, no network).
 *
 * Every reply-path knowledge failure (retrieval miss, abstention,
 * escalation, customer rephrase, low score) becomes a gap event holding
 * ONLY the search-normalized, redacted, truncated question — never raw
 * customer text, phone numbers, or contact identity. Events cluster by
 * stemmed-token similarity, each cluster is classified by likely cause
 * (missing / stale / phrasing / not-retrieved / out-of-scope) and ranked
 * by volume × cost, and repeated clusters become knowledge DRAFTS that a
 * human must complete and approve. A draft never invents an answer: its
 * content is a template with a placeholder the owner replaces, and
 * approval creates an inactive knowledge item (see knowledge-gap-service).
 */

import type { KnowledgeCategory } from "@/constants/knowledge";
import {
  hashInput,
  jaccard,
  normalizeForSearch,
  normalizeText,
  tokenize,
} from "@/modules/knowledge-ai/normalize";

import { meaningfulQueryTokens } from "./knowledge-retrieval";

// ---------------------------------------------------------------------------
// Event types and stored shape
// ---------------------------------------------------------------------------

export const GAP_EVENT_TYPES = [
  "RETRIEVAL_MISS",
  "ABSTENTION",
  "ESCALATION",
  "REPHRASE",
  "LOW_SCORE",
] as const;

export type GapEventType = (typeof GAP_EVENT_TYPES)[number];

export const GAP_EVENT_TYPE_LABELS: Record<GapEventType, string> = {
  RETRIEVAL_MISS: "لم يُسترجع شيء",
  ABSTENTION: "امتناع لضعف الدليل",
  ESCALATION: "تصعيد لبشري",
  REPHRASE: "إعادة صياغة من العميل",
  LOW_SCORE: "درجة استرجاع منخفضة",
};

export type KnowledgeGapEvent = {
  id: string;
  businessId: string;
  conversationId: string | null;
  eventType: GapEventType;
  /** Search-normalized, redacted, truncated — never raw customer text. */
  normalizedQuestion: string;
  questionHash: string;
  bestKeywordScore: number | null;
  bestVectorSimilarity: number | null;
  selectedCount: number;
  selectionMode: string | null;
  reason: string | null;
  createdAtUtc: Date;
};

/** Stored-question cap; matches NVARCHAR(240) in migration 121. */
export const MAX_GAP_QUESTION_CHARS = 240;
/**
 * Hybrid hits at or below this best keyword score count as weak evidence
 * worth an owner look, even though a reply was still generated.
 */
export const LOW_SCORE_KEYWORD_THRESHOLD = 2;
/** Minimum cluster volume before a knowledge draft is proposed. */
export const MIN_DRAFT_CLUSTER_VOLUME = 2;

export function isGapEventType(value: unknown): value is GapEventType {
  return (
    typeof value === "string"
    && (GAP_EVENT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * The only question text ever stored: normalized (hamza/ة/ى folds, digits
 * unified, Franco expanded, light-stemmed — same space as search, so
 * clustering compares like with like), with URLs, emails and long digit
 * runs (phones, ids, card fragments) redacted, truncated to the column
 * cap. Returns "" for input with nothing storable (greeting-only noise is
 * filtered by the caller via meaningful tokens).
 */
export function normalizeGapQuestion(raw: string): string {
  const redacted = raw
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, " ")
    // 7+ digits allowing spaces/dashes between them (phone/id/card shaped).
    .replace(/\d(?:[\s-]?\d){6,}/g, " ");
  return normalizeForSearch(redacted)
    .slice(0, MAX_GAP_QUESTION_CHARS)
    .trim();
}

export function gapQuestionHash(normalizedQuestion: string): string {
  return hashInput(normalizedQuestion);
}

/** Meaningful stemmed tokens of a stored (already normalized) question. */
export function gapQuestionTokens(normalizedQuestion: string): string[] {
  return [...new Set(meaningfulQueryTokens(normalizedQuestion))];
}

// ---------------------------------------------------------------------------
// Signal detection from one reply-path selection
// ---------------------------------------------------------------------------

export type GapSignal = {
  eventType: GapEventType;
  normalizedQuestion: string;
  questionHash: string;
  reason: string;
};

/**
 * Decide whether one knowledge selection is a gap worth recording.
 * Greetings / empty queries are not gaps. A hybrid abstention is the
 * strongest signal; a lexical fallback that selected nothing is a miss;
 * a hybrid hit with only weak keyword evidence is a low-score signal.
 * Escalation and rephrase are detected by their own paths below.
 */
export function detectGapSignal(params: {
  query: string;
  mode: "hybrid" | "hybrid-abstain" | "lexical-fallback";
  reason?: string;
  selectedCount: number;
  bestKeywordScore?: number;
  bestVectorSimilarity?: number | null;
}): GapSignal | null {
  const normalizedQuestion = normalizeGapQuestion(params.query);
  if (!normalizedQuestion) return null;
  const tokens = gapQuestionTokens(normalizedQuestion);
  if (tokens.length === 0) return null;
  // Pure greetings/thanks abstain correctly and are not knowledge gaps.
  const GREETING_TOKENS = new Set([
    "ازيك", "زيك", "اهلا", "مرحبا", "سلام", "صباح", "مسا", "هاي",
    "hello", "hi", "شكرا", "تسلم", "تمام",
  ]);
  if (tokens.every((token) => GREETING_TOKENS.has(token))) return null;

  const base = {
    normalizedQuestion,
    questionHash: gapQuestionHash(normalizedQuestion),
  };
  if (params.mode === "hybrid-abstain") {
    return {
      ...base,
      eventType:
        params.reason === "no_valid_knowledge"
          ? "RETRIEVAL_MISS"
          : "ABSTENTION",
      reason: params.reason ?? "abstain",
    };
  }
  if (params.selectedCount === 0) {
    return { ...base, eventType: "RETRIEVAL_MISS", reason: params.reason ?? "empty_selection" };
  }
  if (
    params.mode === "hybrid"
    && (params.bestKeywordScore ?? 0) <= LOW_SCORE_KEYWORD_THRESHOLD
    && (params.bestVectorSimilarity == null
      || params.bestVectorSimilarity < 0.75)
  ) {
    return { ...base, eventType: "LOW_SCORE", reason: "weak_evidence" };
  }
  return null;
}

const REPHRASE_MARKERS =
  /يعني|قصدي|مش\s*فاهم|مفهمتش|ما\s*فهمت|وضح|اشرح|تاني\s*كده|عيد\s*كلامك/;

/**
 * A customer rephrasing the same question right after an answer is a
 * comprehension gap: the last two inbound messages are similar (stemmed
 * token jaccard ≥ 0.4, not identical) or the newest carries an explicit
 * "I don't understand / I mean" marker while sharing a token with the
 * previous question. Returns the normalized newest question, or null.
 */
export function detectRephrase(
  messages: Array<{ direction: string; textContent: string | null }>,
): string | null {
  const inbound = messages.filter(
    (m) => m.direction === "INBOUND" && m.textContent?.trim(),
  );
  if (inbound.length < 2) return null;
  const previous = inbound[inbound.length - 2]!.textContent!;
  const latest = inbound[inbound.length - 1]!.textContent!;
  const prevTokens = gapQuestionTokens(normalizeGapQuestion(previous));
  const latestNormalized = normalizeGapQuestion(latest);
  const latestTokens = gapQuestionTokens(latestNormalized);
  if (prevTokens.length === 0 || latestTokens.length === 0) return null;
  if (normalizeText(previous) === normalizeText(latest)) return null;
  const similarity = jaccard(prevTokens, latestTokens);
  const shared = latestTokens.some((token) => prevTokens.includes(token));
  if (similarity >= 0.4 || (shared && REPHRASE_MARKERS.test(latest))) {
    return latestNormalized;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Clustering, cause classification, volume × cost ranking
// ---------------------------------------------------------------------------

export const GAP_CAUSES = [
  "MISSING",
  "STALE",
  "PHRASING",
  "NOT_RETRIEVED",
  "OUT_OF_SCOPE",
] as const;

export type GapCause = (typeof GAP_CAUSES)[number];

export const GAP_CAUSE_LABELS: Record<GapCause, string> = {
  MISSING: "معلومة مفقودة من المعرفة",
  STALE: "معلومة قديمة/منتهية",
  PHRASING: "صياغة العميل لا تطابق المعرفة",
  NOT_RETRIEVED: "المعلومة موجودة ولم تُسترجع",
  OUT_OF_SCOPE: "خارج نطاق النشاط",
};

/** Operational cost of one event by type (owner time / lost sale risk). */
export const GAP_EVENT_COST: Record<GapEventType, number> = {
  ESCALATION: 3,
  ABSTENTION: 2,
  RETRIEVAL_MISS: 2,
  REPHRASE: 1.5,
  LOW_SCORE: 1,
};

/** Stale answers are the riskiest; out-of-scope needs no knowledge work. */
export const GAP_CAUSE_COST_MULTIPLIER: Record<GapCause, number> = {
  STALE: 1.5,
  MISSING: 1.2,
  NOT_RETRIEVED: 1,
  PHRASING: 0.8,
  OUT_OF_SCOPE: 0.2,
};

export type GapCluster = {
  /** Stable signature: hash of the sorted representative tokens. */
  clusterKey: string;
  /** Most frequent normalized question in the cluster. */
  representativeQuestion: string;
  /** Distinct normalized variants, most frequent first (max 5). */
  variants: string[];
  events: KnowledgeGapEvent[];
  volume: number;
  eventTypeCounts: Partial<Record<GapEventType, number>>;
  firstSeenUtc: Date;
  lastSeenUtc: Date;
  cause: GapCause;
  causeReason: string;
  /** volume × average event cost × cause multiplier. */
  priorityScore: number;
};

const OUT_OF_SCOPE_PATTERNS =
  /طقس|جو النهارده|اخبار|سياسه|انتخابات|وصفه|طبخ|ترجم|قصيده|نكته|اغنيه|فيلم|ماتش|كوره|دولار|دهب|بورصه|حظك|ابراج/;
const STALE_PATTERNS =
  /عرض|خصم|تخفيض|كوبون|سمعت|كان بكام|السعر القديم|زمان|من فتره|اعلان/;

export type GapKnowledgeContext = {
  /** Titles+aliases+content token sets of currently valid items. */
  validItemTokenSets?: string[][];
  /** Same for expired/superseded/archived items. */
  staleItemTokenSets?: string[][];
};

function bestOverlap(
  questionTokens: string[],
  itemTokenSets: string[][] | undefined,
): number {
  if (!itemTokenSets || questionTokens.length === 0) return 0;
  let best = 0;
  for (const tokens of itemTokenSets) {
    const set = new Set(tokens);
    const shared = questionTokens.filter((t) => set.has(t)).length;
    best = Math.max(best, shared / questionTokens.length);
  }
  return best;
}

/**
 * Heuristic cause classification, in risk order. With knowledge context
 * the overlap of the question's stemmed tokens against valid vs stale
 * items separates "exists but not retrieved" (strong overlap) and
 * "phrasing" (weak overlap) from "missing" (no overlap). Without context
 * only pattern causes (out-of-scope / stale-offer) are asserted and the
 * rest reads as missing — the reason string says which evidence was used,
 * so the owner never mistakes a heuristic for a fact.
 */
export function classifyGapCause(
  representativeQuestion: string,
  context: GapKnowledgeContext = {},
): { cause: GapCause; reason: string } {
  const tokens = gapQuestionTokens(representativeQuestion);
  const text = representativeQuestion;
  if (OUT_OF_SCOPE_PATTERNS.test(text)) {
    return { cause: "OUT_OF_SCOPE", reason: "سؤال خارج خدمات النشاط (نمط معروف)" };
  }
  const staleOverlap = bestOverlap(tokens, context.staleItemTokenSets);
  if (staleOverlap >= 0.5) {
    return {
      cause: "STALE",
      reason: "السؤال يطابق معلومة منتهية/مستبدلة في المعرفة",
    };
  }
  if (STALE_PATTERNS.test(text) && staleOverlap > 0) {
    return {
      cause: "STALE",
      reason: "سؤال عن عرض/سعر قديم يطابق معلومة غير سارية",
    };
  }
  if (STALE_PATTERNS.test(text) && /سمعت|قديم|لسه|زمان/.test(text)) {
    return {
      cause: "STALE",
      reason: "العميل يشير لعرض سمع عنه أو قديم — يُراجع كمعلومة منتهية أولًا",
    };
  }
  const validOverlap = bestOverlap(tokens, context.validItemTokenSets);
  if (validOverlap >= 0.5) {
    return {
      cause: "NOT_RETRIEVED",
      reason: "توجد معلومة سارية تطابق السؤال لكنها لم تُسترجع",
    };
  }
  if (validOverlap >= 0.34) {
    return {
      cause: "PHRASING",
      reason: "تطابق جزئي فقط مع معلومة سارية — الصياغة/الأسماء البديلة ناقصة",
    };
  }
  if (STALE_PATTERNS.test(text)) {
    return {
      cause: "STALE",
      reason: "سؤال عن عرض/خصم لا يوجد في المعرفة السارية (قد يكون منتهيًا)",
    };
  }
  return {
    cause: "MISSING",
    reason: context.validItemTokenSets
      ? "لا تطابق مع أي معلومة سارية"
      : "لا سياق معرفة متاحًا للتصنيف — يُعامل كمفقود",
  };
}

/** Edit distance ≤ 1 (typo tolerance for clustering only). */
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Soft token match count: exact, prefix (≥3 chars), or one-edit typo
 * («باركينج»/«باركنج», «عندكوا»/«عندكو») — customers repeat questions
 * with typos, and exact-token jaccard alone splits those clusters.
 */
function softMatchCount(a: string[], b: string[]): number {
  const used = new Set<number>();
  let matches = 0;
  for (const token of a) {
    const index = b.findIndex(
      (candidate, candidateIndex) =>
        !used.has(candidateIndex)
        && (candidate === token
          || (token.length >= 3
            && candidate.length >= 3
            && (candidate.startsWith(token) || token.startsWith(candidate)))
          || (token.length >= 4 && withinOneEdit(token, candidate))),
    );
    if (index >= 0) {
      used.add(index);
      matches += 1;
    }
  }
  return matches;
}

/**
 * Greedy deterministic clustering over stemmed-token similarity
 * (≥ 0.45 against the cluster's representative tokens, or ≥ 0.6 token
 * containment either way for short/long variants of one question).
 * Events are processed oldest-first so the representative is stable as
 * new events arrive. Output is ranked by priorityScore (volume × cost),
 * ties by most recent activity.
 */
export function clusterGapEvents(
  events: KnowledgeGapEvent[],
  context: GapKnowledgeContext = {},
): GapCluster[] {
  const sorted = [...events].sort(
    (a, b) => a.createdAtUtc.getTime() - b.createdAtUtc.getTime(),
  );
  type Draft = {
    representativeTokens: string[];
    memberTokenSets: string[][];
    events: KnowledgeGapEvent[];
  };
  const drafts: Draft[] = [];
  for (const event of sorted) {
    const tokens = gapQuestionTokens(event.normalizedQuestion);
    let placed: Draft | null = null;
    let bestScore = 0;
    for (const draft of drafts) {
      // Compare against every member, not only the representative:
      // variants chain («عندكوا باركينج» ~ «عندكو باركنج قريب» ~
      // «فيه باركينج قريب من الفرع») and representative-only matching
      // splits them.
      let draftScore = 0;
      for (const memberTokens of draft.memberTokenSets) {
        const shared = softMatchCount(tokens, memberTokens);
        const union = tokens.length + memberTokens.length - shared;
        const similarity = union === 0 ? 0 : shared / union;
        const containment =
          shared / Math.max(1, Math.min(tokens.length, memberTokens.length));
        const score = Math.max(
          similarity,
          shared >= 2 && containment >= 0.5 ? containment : 0,
        );
        draftScore = Math.max(draftScore, score);
      }
      if (draftScore >= 0.45 && draftScore > bestScore) {
        placed = draft;
        bestScore = draftScore;
      }
    }
    if (placed) {
      placed.events.push(event);
      placed.memberTokenSets.push(tokens);
    } else {
      drafts.push({
        representativeTokens: tokens,
        memberTokenSets: [tokens],
        events: [event],
      });
    }
  }

  const clusters = drafts.map((draft): GapCluster => {
    const frequency = new Map<string, number>();
    for (const event of draft.events) {
      frequency.set(
        event.normalizedQuestion,
        (frequency.get(event.normalizedQuestion) ?? 0) + 1,
      );
    }
    const variants = [...frequency.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([question]) => question);
    const representativeQuestion = variants[0]!;
    const eventTypeCounts: Partial<Record<GapEventType, number>> = {};
    let costSum = 0;
    for (const event of draft.events) {
      eventTypeCounts[event.eventType] =
        (eventTypeCounts[event.eventType] ?? 0) + 1;
      costSum += GAP_EVENT_COST[event.eventType];
    }
    const { cause, reason } = classifyGapCause(representativeQuestion, context);
    const times = draft.events.map((e) => e.createdAtUtc.getTime());
    return {
      clusterKey: hashInput(
        [...gapQuestionTokens(representativeQuestion)].sort().join(" "),
      ),
      representativeQuestion,
      variants,
      events: draft.events,
      volume: draft.events.length,
      eventTypeCounts,
      firstSeenUtc: new Date(Math.min(...times)),
      lastSeenUtc: new Date(Math.max(...times)),
      cause,
      causeReason: reason,
      priorityScore:
        Math.round(costSum * GAP_CAUSE_COST_MULTIPLIER[cause] * 100) / 100,
    };
  });

  return clusters.sort(
    (a, b) =>
      b.priorityScore - a.priorityScore
      || b.lastSeenUtc.getTime() - a.lastSeenUtc.getTime()
      || a.clusterKey.localeCompare(b.clusterKey),
  );
}

// ---------------------------------------------------------------------------
// Draft proposal from a cluster (human completes + approves)
// ---------------------------------------------------------------------------

export const DRAFT_ANSWER_PLACEHOLDER = "[اكتب الإجابة الصحيحة هنا]";

const CATEGORY_HINTS: Array<{ pattern: RegExp; category: KnowledgeCategory }> = [
  { pattern: /فرع|عنوان|لوكيشن|مكان|مواعيد|يفتح|يقفل|باركينج|ركنه/, category: "LOCATION_INFO" },
  { pattern: /سعر|بكام|خدمه|قص|حلاقه|دقن|باقه|تنظيف|صبغه/, category: "SERVICE" },
  { pattern: /خصم|عرض|دفع|فيزا|كاش|الغاء|تاجيل|سياسه/, category: "POLICY" },
  { pattern: /حجز|ميعاد|موعد|انتظار/, category: "FAQ" },
];

export type GapDraftProposal = {
  clusterKey: string;
  title: string;
  content: string;
  category: KnowledgeCategory;
  aliases: string[];
  cause: GapCause;
  volume: number;
  priorityScore: number;
};

/**
 * Build the owner-review draft for one cluster. The content is a template
 * naming the repeated question and carrying DRAFT_ANSWER_PLACEHOLDER —
 * approval is refused while the placeholder remains, so no invented or
 * empty answer can become knowledge. Aliases are the observed question
 * variants, which is exactly the phrasing evidence M2 aliases exist for.
 */
export function draftProposalFromCluster(cluster: GapCluster): GapDraftProposal {
  const hint = CATEGORY_HINTS.find((entry) =>
    entry.pattern.test(cluster.representativeQuestion),
  );
  return {
    clusterKey: cluster.clusterKey,
    title: `سؤال متكرر: ${cluster.representativeQuestion}`.slice(0, 300),
    content: [
      `سؤال تكرر من العملاء ${cluster.volume} مرة: «${cluster.representativeQuestion}»`,
      `الإجابة: ${DRAFT_ANSWER_PLACEHOLDER}`,
    ].join("\n"),
    category: hint?.category ?? "FAQ",
    aliases: cluster.variants.slice(0, 5),
    cause: cluster.cause,
    volume: cluster.volume,
    priorityScore: cluster.priorityScore,
  };
}

/** Token sets for cause classification from knowledge items (valid/stale). */
export function knowledgeTokenSets(
  items: Array<{ title: string; content: string; aliases?: string[] }>,
): string[][] {
  return items.map((item) =>
    tokenize(`${item.title} ${(item.aliases ?? []).join(" ")} ${item.content}`),
  );
}

export function isKnowledgeGapRecordingEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.KNOWLEDGE_GAP_RECORDING_ENABLED !== "false";
}
