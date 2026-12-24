/**
 * Reply context budget harness: measure, cap, degrade — in that order.
 *
 * Before this, each injection block had its own cap (knowledge 12k chars,
 * customer facts 2k, conversation memory 1.4k) but nothing capped the
 * TOTAL, and verbatim history (16 messages) had no char cap at all: one
 * huge WhatsApp message (or sixteen) could blow the prompt, the latency,
 * and the bill. This module is the single place that measures every
 * injected section (chars + approximate tokens), counts provider calls
 * per reply, and enforces hard ceilings with a fixed degradation ladder:
 *
 *   1. shrink customer facts   (personalization is nice, not load-bearing)
 *   2. shrink summary/memory   (older context, already lossy)
 *   3. shrink knowledge        (authoritative facts — degraded last,
 *                               lowest-ranked items dropped first)
 *
 * History and live ERP context are never degraded by the ladder (the
 * customer's latest words and current operational truth outrank memory),
 * but history still gets absolute per-message/total caps so a giant
 * message cannot bypass the ceiling; the newest message is preserved
 * longest. Degradation only ever REMOVES context — it never rewrites
 * facts — and every step taken is reported for logging.
 *
 * Token estimate: Arabic tokenizes denser than English (~2–3 chars per
 * token on Gemini-class tokenizers vs ~4 for English). ceil(chars / 2.5)
 * is a deliberately conservative approximation for budgeting/logging,
 * NOT billing truth; provider-reported usage stays in ai-cost.
 */

export const CONTEXT_BUDGET = {
  /** Hard ceiling for all injected context sections combined (chars). */
  maxTotalInjectedChars: 20_000,
  /** Per-section ceilings (chars), aligned with existing block budgets. */
  maxKnowledgeChars: 12_000,
  maxCustomerFactsChars: 2_000,
  maxMemoryChars: 1_400,
  maxLiveContextChars: 4_000,
  /** Verbatim history: total and per-message caps (newest kept longest). */
  maxHistoryChars: 8_000,
  maxHistoryMessageChars: 2_000,
  /** Provider-call ceilings per reply (generation + retrieval helpers). */
  maxModelCallsPerReply: 1,
  maxEmbeddingCallsPerReply: 3,
  maxEmbeddingTextsPerReply: 64,
} as const;

export type ContextBudgetLimits = {
  [K in keyof typeof CONTEXT_BUDGET]: number;
};

export type ContextSections = {
  knowledge: string;
  customerFacts: string | null;
  memory: string | null;
  liveContext: string | null;
  /** Verbatim history lines, oldest → newest. */
  history: string[];
};

export type SectionMeasure = { chars: number; approxTokens: number };

export type ContextMeasure = {
  knowledge: SectionMeasure;
  customerFacts: SectionMeasure;
  memory: SectionMeasure;
  liveContext: SectionMeasure;
  history: SectionMeasure;
  total: SectionMeasure;
};

export function estimateApproxTokens(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 2.5);
}

function measureText(text: string | null | undefined): SectionMeasure {
  const chars = typeof text === "string" ? text.length : 0;
  return { chars, approxTokens: estimateApproxTokens(chars) };
}

export function measureContext(sections: ContextSections): ContextMeasure {
  const knowledge = measureText(sections.knowledge);
  const customerFacts = measureText(sections.customerFacts);
  const memory = measureText(sections.memory);
  const liveContext = measureText(sections.liveContext);
  const historyChars = sections.history.reduce(
    (sum, line) => sum + (typeof line === "string" ? line.length + 1 : 0),
    0,
  );
  const history: SectionMeasure = {
    chars: historyChars,
    approxTokens: estimateApproxTokens(historyChars),
  };
  const totalChars =
    knowledge.chars
    + customerFacts.chars
    + memory.chars
    + liveContext.chars
    + history.chars;
  return {
    knowledge,
    customerFacts,
    memory,
    liveContext,
    history,
    total: { chars: totalChars, approxTokens: estimateApproxTokens(totalChars) },
  };
}

/** Provider calls spent producing one reply. */
export type ReplyCallMeter = {
  modelCalls: number;
  embeddingCalls: number;
  embeddingTexts: number;
  rerankerCalls: number;
  /** Post-send helpers (never on the reply's critical path). */
  summarizerCalls: number;
  extractorCalls: number;
};

export function emptyCallMeter(): ReplyCallMeter {
  return {
    modelCalls: 0,
    embeddingCalls: 0,
    embeddingTexts: 0,
    rerankerCalls: 0,
    summarizerCalls: 0,
    extractorCalls: 0,
  };
}

export type CallBudgetVerdict = {
  withinBudget: boolean;
  violations: string[];
};

export function checkCallBudget(
  meter: ReplyCallMeter,
  limits: ContextBudgetLimits = CONTEXT_BUDGET,
): CallBudgetVerdict {
  const violations: string[] = [];
  if (meter.modelCalls > limits.maxModelCallsPerReply) {
    violations.push(
      `model_calls:${meter.modelCalls}>${limits.maxModelCallsPerReply}`,
    );
  }
  if (meter.embeddingCalls > limits.maxEmbeddingCallsPerReply) {
    violations.push(
      `embedding_calls:${meter.embeddingCalls}>${limits.maxEmbeddingCallsPerReply}`,
    );
  }
  if (meter.embeddingTexts > limits.maxEmbeddingTextsPerReply) {
    violations.push(
      `embedding_texts:${meter.embeddingTexts}>${limits.maxEmbeddingTextsPerReply}`,
    );
  }
  return { withinBudget: violations.length === 0, violations };
}

export type DegradationStep =
  | "history_message_truncated"
  | "history_trimmed"
  | "customer_facts_shrunk"
  | "customer_facts_dropped"
  | "memory_shrunk"
  | "memory_dropped"
  | "knowledge_shrunk"
  | "live_context_truncated";

export type BudgetedContext = {
  sections: ContextSections;
  before: ContextMeasure;
  after: ContextMeasure;
  steps: DegradationStep[];
  /** True when even full degradation cannot fit (history/ERP alone). */
  stillOverBudget: boolean;
};

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Shrink a line-structured block (facts/memory) by dropping trailing
 * lines whole — never cut a fact mid-line unless even the first line
 * overflows, in which case the block is dropped rather than mangled.
 * The header lines (first two) are kept whenever any content survives,
 * because they carry the inform-never-authorize / unverified rules.
 */
function shrinkBlock(block: string, maxChars: number): string | null {
  if (block.length <= maxChars) return block;
  if (maxChars <= 0) return null;
  const lines = block.split("\n");
  const headerCount = Math.min(2, lines.length);
  const kept = lines.slice(0, headerCount);
  let used = kept.join("\n").length;
  if (used > maxChars) return null;
  for (const line of lines.slice(headerCount)) {
    if (used + 1 + line.length > maxChars) continue;
    kept.push(line);
    used += 1 + line.length;
  }
  // Header alone (no surviving content line) is dead weight: drop it.
  if (kept.length === headerCount && lines.length > headerCount) return null;
  return kept.join("\n");
}

/**
 * Enforce section + total ceilings. Pure and deterministic; the caller
 * maps the result back onto its own structures (knowledge items, memory
 * context) or passes pre-rendered blocks. Knowledge is passed as ranked
 * item texts (best first) so degradation drops the tail, and returned in
 * the same shape via `knowledgeItems`.
 */
export function enforceContextBudget(params: {
  knowledgeItems: string[];
  customerFacts: string | null;
  memory: string | null;
  liveContext: string | null;
  history: string[];
  limits?: Partial<ContextBudgetLimits>;
}): BudgetedContext & {
  knowledgeItems: string[];
  /** Indexes into the input knowledgeItems that survived, in order. */
  knowledgeKeptIndexes: number[];
} {
  const limits: ContextBudgetLimits = { ...CONTEXT_BUDGET, ...params.limits };
  const steps: DegradationStep[] = [];

  let knowledgeKeptIndexes = params.knowledgeItems
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => typeof item === "string" && item.length > 0)
    .map(({ index }) => index);
  let knowledgeItems = knowledgeKeptIndexes.map(
    (index) => params.knowledgeItems[index]!,
  );
  let customerFacts = params.customerFacts?.trim() ? params.customerFacts : null;
  let memory = params.memory?.trim() ? params.memory : null;
  let liveContext = params.liveContext?.trim() ? params.liveContext : null;
  let history = params.history.filter((line) => typeof line === "string");

  const snapshot = (): ContextSections => ({
    knowledge: knowledgeItems.join("\n\n"),
    customerFacts,
    memory,
    liveContext,
    history,
  });
  const before = measureContext(snapshot());

  // Absolute history caps first (not part of the degradation ladder):
  // per-message, then total keeping the newest messages.
  let historyChanged = false;
  history = history.map((line) => {
    if (line.length <= limits.maxHistoryMessageChars) return line;
    historyChanged = true;
    return truncate(line, limits.maxHistoryMessageChars);
  });
  if (historyChanged) steps.push("history_message_truncated");
  let historyChars = history.reduce((sum, line) => sum + line.length + 1, 0);
  if (historyChars > limits.maxHistoryChars) {
    const kept: string[] = [];
    let used = 0;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const cost = history[i]!.length + 1;
      if (kept.length > 0 && used + cost > limits.maxHistoryChars) break;
      kept.unshift(history[i]!);
      used += cost;
    }
    // Even the newest message alone may overflow a tiny ceiling: truncate
    // it rather than dropping the customer's actual words entirely.
    if (used > limits.maxHistoryChars && kept.length === 1) {
      kept[0] = truncate(kept[0]!, limits.maxHistoryChars);
    }
    history = kept;
    historyChars = used;
    steps.push("history_trimmed");
  }

  if (liveContext && liveContext.length > limits.maxLiveContextChars) {
    liveContext = truncate(liveContext, limits.maxLiveContextChars);
    steps.push("live_context_truncated");
  }

  // Per-section ceilings.
  if (customerFacts && customerFacts.length > limits.maxCustomerFactsChars) {
    const shrunk = shrinkBlock(customerFacts, limits.maxCustomerFactsChars);
    steps.push(shrunk ? "customer_facts_shrunk" : "customer_facts_dropped");
    customerFacts = shrunk;
  }
  if (memory && memory.length > limits.maxMemoryChars) {
    const shrunk = shrinkBlock(memory, limits.maxMemoryChars);
    steps.push(shrunk ? "memory_shrunk" : "memory_dropped");
    memory = shrunk;
  }
  const knowledgeChars = () => knowledgeItems.join("\n\n").length;
  if (knowledgeChars() > limits.maxKnowledgeChars) {
    const shrunk = shrinkKnowledgeItems(
      knowledgeItems,
      knowledgeKeptIndexes,
      limits.maxKnowledgeChars,
    );
    knowledgeItems = shrunk.items;
    knowledgeKeptIndexes = shrunk.indexes;
    steps.push("knowledge_shrunk");
  }

  // Total ceiling: fixed degradation ladder facts → memory → knowledge.
  const overBy = () =>
    measureContext(snapshot()).total.chars - limits.maxTotalInjectedChars;
  if (overBy() > 0 && customerFacts) {
    const target = Math.max(0, customerFacts.length - overBy());
    const shrunk = target > 0 ? shrinkBlock(customerFacts, target) : null;
    steps.push(shrunk ? "customer_facts_shrunk" : "customer_facts_dropped");
    customerFacts = shrunk;
  }
  if (overBy() > 0 && memory) {
    const target = Math.max(0, memory.length - overBy());
    const shrunk = target > 0 ? shrinkBlock(memory, target) : null;
    steps.push(shrunk ? "memory_shrunk" : "memory_dropped");
    memory = shrunk;
  }
  if (overBy() > 0 && knowledgeItems.length > 0) {
    const target = Math.max(0, knowledgeChars() - overBy());
    const shrunk = shrinkKnowledgeItems(
      knowledgeItems,
      knowledgeKeptIndexes,
      target,
    );
    knowledgeItems = shrunk.items;
    knowledgeKeptIndexes = shrunk.indexes;
    steps.push("knowledge_shrunk");
  }

  const after = measureContext(snapshot());
  return {
    sections: snapshot(),
    knowledgeItems,
    knowledgeKeptIndexes,
    before,
    after,
    steps: [...new Set(steps)],
    stillOverBudget: after.total.chars > limits.maxTotalInjectedChars,
  };
}

/** Drop lowest-ranked (tail) items whole; truncate only a lone survivor. */
function shrinkKnowledgeItems(
  items: string[],
  indexes: number[],
  maxChars: number,
): { items: string[]; indexes: number[] } {
  if (maxChars <= 0) return { items: [], indexes: [] };
  const kept: string[] = [];
  const keptIndexes: number[] = [];
  let used = 0;
  items.forEach((item, position) => {
    const cost = item.length + (kept.length > 0 ? 2 : 0);
    if (kept.length > 0 && used + cost > maxChars) return;
    kept.push(item);
    keptIndexes.push(indexes[position]!);
    used += cost;
  });
  if (kept.length === 1 && kept[0]!.length > maxChars) {
    kept[0] = truncate(kept[0]!, maxChars);
  }
  return { items: kept, indexes: keptIndexes };
}
