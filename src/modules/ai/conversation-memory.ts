/**
 * Milestone 1 — rolling conversation summary + deterministic slots.
 *
 * Pure logic only (no DB, no network) so every rule here is unit-testable
 * without keys. The summary covers messages older than the verbatim history
 * window the reply provider already receives; slots are customer-stated
 * preferences extracted with deterministic Arabic patterns, stored separately
 * from the summary text.
 *
 * Hard rule enforced here and in the reply prompt: numbers, prices, dates and
 * times are never taken from the summary. Summary text is numeric-redacted in
 * code before storage and again before injection; the only time-like value
 * that survives is the customer-stated requested-time slot, always labelled
 * as an unconfirmed preference, never a booking.
 */

export type MemoryMessage = {
  direction: "INBOUND" | "OUTBOUND";
  textContent: string | null;
};

export type ConversationSlots = {
  branch?: string;
  service?: string;
  /** Customer-stated preference only — never a confirmed appointment. */
  requestedTime?: string;
  customerName?: string;
};

export type ConversationMemoryContext = {
  summaryText: string;
  slots: ConversationSlots;
};

/** Stored summary cap (chars). Injection budget below is the binding limit. */
export const MAX_SUMMARY_CHARS = 1_200;
/** Fixed char budget for the whole injected memory block (header+slots+summary). */
export const MAX_MEMORY_BLOCK_CHARS = 1_400;
/** Re-summarize once this many new messages have aged out of the window. */
export const SUMMARY_REFRESH_BATCH_MESSAGES = 8;
/** Bound one refresh so a huge backlog folds over several replies. */
export const MAX_FOLD_MESSAGES_PER_REFRESH = 60;
/** Cap summarizer input so cost/latency stay bounded on long threads. */
export const MAX_SUMMARIZER_INPUT_CHARS = 12_000;

export const SUMMARY_HEADERS = {
  customerRequest: "طلب العميل",
  decided: "ما تقرر",
  open: "المفتوح",
} as const;

export type StructuredSummary = {
  customerRequest: string;
  decided: string;
  open: string;
};

const EMPTY_DECIDED = "لا شيء مؤكد بعد";
const EMPTY_OPEN = "غير محدد";
const REDACTED = "…";

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const EASTERN_ARABIC_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

export function normalizeDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (ch) => {
    const a = ARABIC_INDIC_DIGITS.indexOf(ch);
    if (a >= 0) return String(a);
    return String(EASTERN_ARABIC_DIGITS.indexOf(ch));
  });
}

/** Light normalization for pattern matching: hamza/yaa/diacritics/tatweel. */
function normalizeForMatching(text: string): string {
  return normalizeDigits(text)
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/ـ/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanSlotValue(raw: string, maxChars = 60): string | undefined {
  const value = raw
    .replace(/[0-9٠-٩۰-۹]/g, "")
    .replace(/[،,.؟?!:؛;()[\]{}"«»]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars)
    .trim();
  return value.length >= 2 ? value : undefined;
}

// ---------------------------------------------------------------------------
// Numeric-fact redaction (code-level protection, not just prompt wording)
// ---------------------------------------------------------------------------

const ARABIC_NUMBER_WORDS =
  "واحد|واحدة|اتنين|اثنين|تلاتة|ثلاثة|اربعة|أربعة|خمسة|ستة|سبعة|تمانية|ثمانية|تسعة|عشرة|حداشر|اتناشر|عشرين|تلاتين|ثلاثين|اربعين|أربعين|خمسين|ستين|سبعين|تمانين|ثمانين|تسعين|مية|مائة|مئة|ميتين|مائتين|الف|ألف|الفين|ألفين";

/**
 * Remove numeric facts from summary text: digit amounts, times, percentages,
 * phone-like runs, and spelled-out amounts tied to a currency or to "الساعة".
 * Deliberately aggressive — a mangled summary is safe, a quoted price from a
 * summary is not. Spelled-out numbers with no currency/time anchor can still
 * survive; the reply system prompt is the second layer for those.
 */
export function redactNumericFacts(text: string): string {
  if (typeof text !== "string") return "";
  let out = normalizeDigits(text);
  // Spelled-out amount + currency, e.g. "خمسمية جنيه" / "خمسة ريال".
  out = out.replace(
    new RegExp(`(?:${ARABIC_NUMBER_WORDS})(?:\\s*(?:و|و\\s*)?(?:${ARABIC_NUMBER_WORDS}))*\\s*(?:جنيه|جنية|ريال|دولار|درهم|دينار)`, "g"),
    REDACTED,
  );
  // Spelled-out clock time, e.g. "الساعة خمسة".
  out = out.replace(
    new RegExp(`الساع[ةه]\\s*(?:${ARABIC_NUMBER_WORDS})`, "g"),
    `الساعة ${REDACTED}`,
  );
  // Any remaining digit run (amounts, times, dates, phones, percents).
  out = out.replace(/[0-9]+(?:[.,:/-][0-9]+)*%?/g, REDACTED);
  out = out.replace(/٪/g, REDACTED);
  // Collapse repeated redaction markers.
  out = out.replace(new RegExp(`(?:${REDACTED}[\\s،,]*){2,}`, "g"), `${REDACTED} `);
  return out.replace(/[ \t]+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Structured summary: format / parse / sanitize
// ---------------------------------------------------------------------------

export function formatStructuredSummary(summary: StructuredSummary): string {
  return [
    `${SUMMARY_HEADERS.customerRequest}: ${summary.customerRequest || EMPTY_OPEN}`,
    `${SUMMARY_HEADERS.decided}: ${summary.decided || EMPTY_DECIDED}`,
    `${SUMMARY_HEADERS.open}: ${summary.open || EMPTY_OPEN}`,
  ].join("\n");
}

export function parseStructuredSummary(text: string | null | undefined): StructuredSummary {
  const raw = (typeof text === "string" ? text : "").trim();
  if (!raw) {
    return { customerRequest: "", decided: EMPTY_DECIDED, open: EMPTY_OPEN };
  }
  const section = (header: string): string => {
    const match = raw.match(
      new RegExp(`${header}\\s*[:：]\\s*([^\\n]*)`),
    );
    return match?.[1]?.trim() ?? "";
  };
  const customerRequest = section(SUMMARY_HEADERS.customerRequest);
  if (!customerRequest) {
    // Unstructured model output: keep it as the request, invent nothing else.
    return {
      customerRequest: raw.replace(/\n+/g, " ").slice(0, MAX_SUMMARY_CHARS),
      decided: EMPTY_DECIDED,
      open: EMPTY_OPEN,
    };
  }
  return {
    customerRequest,
    decided: section(SUMMARY_HEADERS.decided) || EMPTY_DECIDED,
    open: section(SUMMARY_HEADERS.open) || EMPTY_OPEN,
  };
}

/** Redact + structure + cap. Applied before storage AND before injection. */
export function sanitizeSummaryText(raw: string): string {
  const parsed = parseStructuredSummary(redactNumericFacts(raw));
  const formatted = formatStructuredSummary({
    customerRequest: parsed.customerRequest.slice(0, 600),
    decided: parsed.decided.slice(0, 300),
    open: parsed.open.slice(0, 300),
  });
  return formatted.length > MAX_SUMMARY_CHARS
    ? `${formatted.slice(0, MAX_SUMMARY_CHARS - 1).trim()}…`
    : formatted;
}

// ---------------------------------------------------------------------------
// Deterministic slot extraction (customer-stated, last value wins)
// ---------------------------------------------------------------------------

const SLOT_STOPWORDS = new Set([
  "عاوز", "عايز", "عاوزة", "عايزة", "محتاج", "ممكن", "من", "فضلك", "لو",
  "سمحت", "امتي", "امتى", "الساعة", "الساعه", "بكرة", "بكره", "النهاردة",
  "النهارده", "اليوم", "في", "على", "علي", "ده", "دي", "دا", "اللي", "ايه",
  "إيه", "فين", "عندكم", "بتاعكم", "حق", "تمام", "او", "أو", "ولا", "بس",
  "كمان", "طيب", "خلاص", "شكرا", "شكرًا", "احجز", "حجز", "موعد", "معاد",
  "فلوس", "وقت", "رقم", "عنوان", "حاجة", "حاجه", "خبر", "علم",
]);

function trimSlotWords(raw: string, maxWords = 2): string | undefined {
  const words = raw.split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (const word of words) {
    if (kept.length >= maxWords) break;
    if (SLOT_STOPWORDS.has(word)) {
      if (kept.length === 0) return undefined;
      break;
    }
    kept.push(word);
  }
  return cleanSlotValue(kept.join(" "));
}

const BRANCH_PATTERNS: RegExp[] = [
  // فرعكم اللي في جليم / الفرع اللي في سابا باشا
  /(?:ال)?فرع(?:كم|نا)?\s+اللي\s+في\s+([^\s،,.؟?]+(?:\s+[^\s،,.؟?]+)?)/g,
  // في فرع جليم / لفرع كامب شيزار / فرع جليم (not: أقرب فرع / أي فرع)
  /(?<!اقرب\s|أقرب\s|اي\s|أي\s)(?:في\s+|ل|على\s+|علي\s+)?فرع\s+([^\s،,.؟?]+(?:\s+[^\s،,.؟?]+)?)/g,
];

const SERVICE_KEYWORDS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /قص(?:\s+(?:شعر|الشعر))?(?=\s|$)|haircut/i, label: "قص شعر" },
  { pattern: /حلاق[ةه]|shave/i, label: "حلاقة" },
  { pattern: /دقن|ذقن|لحي[ةه]|beard/i, label: "ذقن" },
  { pattern: /صبغ[ةه]|hair\s*colou?r/i, label: "صبغة" },
  { pattern: /بروتين|protein/i, label: "بروتين" },
  { pattern: /كيراتين|keratin/i, label: "كيراتين" },
  { pattern: /تنظيف\s*بشر[ةه]|facial/i, label: "تنظيف بشرة" },
  { pattern: /حمام\s*مغربي/i, label: "حمام مغربي" },
  { pattern: /مساج|massage/i, label: "مساج" },
  { pattern: /باديكير|pedicure/i, label: "باديكير" },
  { pattern: /مانيكير|manicure/i, label: "مانيكير" },
  { pattern: /استشوار|سيشوار|blow\s*dry/i, label: "استشوار" },
  { pattern: /فرد(?:\s+(?:شعر|الشعر))?(?=\s|$)/i, label: "فرد شعر" },
  { pattern: /تفتيح/i, label: "تفتيح" },
  { pattern: /باكدج\s*العريس|باقة\s*العريس/i, label: "باكدج العريس" },
];

const DAY_WORDS =
  "السبت|الاحد|الأحد|الاتنين|الاثنين|التلات|الثلاثاء|الاربع|الأربعاء|الخميس|الجمعة|الجمعه";
const RELATIVE_DAY = "بعد\\s*بكرة|بعد\\s*بكره|بكرة|بكره|النهاردة|النهارده|اليوم|bokra|bukra";
const TIME_OF_DAY = "صباحا|صباحًا|مساء|مساءً|ظهرا|ظهرًا|عصرا|عصرًا|بالليل|بليل|الصبح|الضهر|الظهر";

const REQUESTED_TIME_PATTERNS: RegExp[] = [
  // بكرة الساعة 5 مساء / يوم السبت الساعة ٧ / el sa3a 5
  new RegExp(
    `(?:يوم\\s+)?(${RELATIVE_DAY}|${DAY_WORDS})\\s+(?:الساع[ةه]|el\\s*sa3a)\\s*([0-9]{1,2}(?::[0-9]{2})?)\\s*(${TIME_OF_DAY})?`,
    "gi",
  ),
  // الساعة 5 مساء (no day)
  new RegExp(`(?:الساع[ةه]|el\\s*sa3a)\\s*([0-9]{1,2}(?::[0-9]{2})?)\\s*(${TIME_OF_DAY})?`, "gi"),
  // Day only, with booking context: بكرة / بعد بكرة / يوم السبت / السبت الجاي.
  // Bare اليوم/النهاردة or a weekday alone is too often small talk or an
  // opening-hours question to record as a requested time.
  new RegExp(
    `(بعد\\s*بكرة|بعد\\s*بكره|بكرة|بكره|bokra|bukra|يوم\\s+(?:${DAY_WORDS})|(?:${DAY_WORDS})\\s+الجاي)`,
    "gi",
  ),
];

const NAME_PATTERNS: RegExp[] = [
  /(?:اسمي|الاسم)\s*[:：]?\s+([^\s،,.؟?]+(?:\s+[^\s،,.؟?]+)?)/g,
  /(?:معاك|معك)\s+([^\s،,.؟?]+(?:\s+[^\s،,.؟?]+)?)/g,
  /my name is\s+([a-z]+(?:\s+[a-z]+)?)/gi,
];

function extractSlotsFromText(text: string, into: ConversationSlots): void {
  const normalized = normalizeForMatching(text);

  for (const pattern of BRANCH_PATTERNS) {
    for (const match of normalized.matchAll(pattern)) {
      const branch = trimSlotWords(match[1] ?? "");
      if (branch && !/^(اقرب|أقرب|اي|أي|اللي)$/.test(branch)) {
        into.branch = branch;
      }
    }
  }

  // Service: last keyword mention in the message wins.
  let lastService: { index: number; label: string } | null = null;
  for (const { pattern, label } of SERVICE_KEYWORDS) {
    const global = new RegExp(pattern.source, "gi");
    for (const match of normalized.matchAll(global)) {
      if (!lastService || match.index >= lastService.index) {
        lastService = { index: match.index, label };
      }
    }
  }
  // Explicit "خدمة X" overrides keyword guess only when it appears later.
  for (const match of normalized.matchAll(/خدم[ةه]\s*[:：]?\s+([^\s،,.؟?]+(?:\s+[^\s،,.؟?]+)?)/g)) {
    const service = trimSlotWords(match[1] ?? "");
    if (service && (!lastService || match.index >= lastService.index)) {
      lastService = { index: match.index, label: service };
    }
  }
  if (lastService) into.service = lastService.label;

  for (const pattern of REQUESTED_TIME_PATTERNS) {
    let foundInPattern = false;
    for (const match of normalized.matchAll(pattern)) {
      const value = match[0].replace(/\s+/g, " ").trim().slice(0, 60);
      if (value) {
        into.requestedTime = value;
        foundInPattern = true;
      }
    }
    // Most specific pattern first; a day+time match beats a bare day.
    if (foundInPattern) break;
  }

  for (const pattern of NAME_PATTERNS) {
    for (const match of normalized.matchAll(pattern)) {
      const name = trimSlotWords(match[1] ?? "");
      if (name) into.customerName = name;
    }
  }
}

/**
 * Extract slots from customer (INBOUND) messages in order. Corrections need
 * no special casing: scanning oldest → newest and overwriting means the last
 * stated value always wins, within a message and across messages.
 */
export function extractSlotsFromMessages(
  messages: MemoryMessage[],
  base: ConversationSlots = {},
): ConversationSlots {
  const slots: ConversationSlots = { ...base };
  for (const message of Array.isArray(messages) ? messages : []) {
    if (
      message?.direction !== "INBOUND"
      || typeof message.textContent !== "string"
      || !message.textContent.trim()
    ) {
      continue;
    }
    // Cap per-message scan: slots live in normal sentences, and a giant
    // message must not make the pattern pass unbounded.
    extractSlotsFromText(message.textContent.slice(0, 2_000), slots);
  }
  return slots;
}

export function mergeSlots(
  base: ConversationSlots,
  next: ConversationSlots,
): ConversationSlots {
  return {
    branch: next.branch ?? base.branch,
    service: next.service ?? base.service,
    requestedTime: next.requestedTime ?? base.requestedTime,
    customerName: next.customerName ?? base.customerName,
  };
}

export function hasAnySlot(slots: ConversationSlots): boolean {
  return Boolean(
    slots.branch || slots.service || slots.requestedTime || slots.customerName,
  );
}

export function serializeSlots(slots: ConversationSlots): string {
  const clean: ConversationSlots = {
    branch: slots.branch ? cleanSlotValue(slots.branch) : undefined,
    service: slots.service ? cleanSlotValue(slots.service) : undefined,
    // Requested time is the one slot allowed to keep its digits; it is a
    // customer preference and is labelled unconfirmed wherever injected.
    requestedTime: slots.requestedTime
      ? normalizeDigits(slots.requestedTime).slice(0, 60).trim() || undefined
      : undefined,
    customerName: slots.customerName
      ? cleanSlotValue(slots.customerName)
      : undefined,
  };
  return JSON.stringify(clean);
}

export function parseSlotsJson(json: string | null | undefined): ConversationSlots {
  if (!json?.trim()) return {};
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const str = (value: unknown): string | undefined =>
      typeof value === "string" && value.trim() ? value.trim() : undefined;
    return {
      branch: str(parsed.branch) ? cleanSlotValue(str(parsed.branch)!) : undefined,
      service: str(parsed.service) ? cleanSlotValue(str(parsed.service)!) : undefined,
      requestedTime: str(parsed.requestedTime)?.slice(0, 60),
      customerName: str(parsed.customerName)
        ? cleanSlotValue(str(parsed.customerName)!)
        : undefined,
    };
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Refresh planning
// ---------------------------------------------------------------------------

export type SummaryRefreshPlan = {
  due: boolean;
  /** Oldest-message offset to start folding from (inclusive). */
  foldFrom: number;
  /** Offset to fold up to (exclusive); becomes the new summarized count. */
  foldTo: number;
};

/**
 * The summary folds every message older than the verbatim history window.
 * First fold happens as soon as anything ages out; later folds batch by
 * SUMMARY_REFRESH_BATCH_MESSAGES so summarization is not paid per message.
 */
export function planSummaryRefresh(params: {
  totalMessages: number;
  summarizedMessageCount: number;
  historyWindowMessages: number;
}): SummaryRefreshPlan {
  const target = params.totalMessages - params.historyWindowMessages;
  const summarized = Math.max(0, params.summarizedMessageCount);
  if (target <= summarized) {
    return { due: false, foldFrom: summarized, foldTo: summarized };
  }
  const agedOut = target - summarized;
  if (summarized > 0 && agedOut < SUMMARY_REFRESH_BATCH_MESSAGES) {
    return { due: false, foldFrom: summarized, foldTo: summarized };
  }
  return {
    due: true,
    foldFrom: summarized,
    foldTo: Math.min(target, summarized + MAX_FOLD_MESSAGES_PER_REFRESH),
  };
}

// ---------------------------------------------------------------------------
// Summarizer interface + deterministic fallback + prompt
// ---------------------------------------------------------------------------

export type SummarizeInput = {
  previousSummary: string | null;
  messages: MemoryMessage[];
  /** For provider-cost metering only; never part of the prompt. */
  businessId?: string;
};

export interface ConversationSummarizer {
  summarize(input: SummarizeInput): Promise<string>;
}

function snippet(text: string, maxChars = 140): string {
  const clean = redactNumericFacts(text).replace(/\s+/g, " ").trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1).trim()}…` : clean;
}

const DECIDED_KEYWORDS = /تم\s|اتاكد|تاكد|تأكد|حجزنا|هنستناك|مستنينك|موعدك|معادك|confirmed/i;
const OPEN_KEYWORDS = /[؟?]|عاوز|عايز|ممكن|محتاج|امتي|امتى|بكام|فين|ازاي|إزاي/;

/**
 * Extractive fallback used when no Gemini key is configured or the model
 * call fails. Never invents: request = customer snippets, decided = only
 * outbound lines with explicit confirmation wording, open = last customer
 * question/request. Output is still numeric-redacted by the caller.
 */
export function deterministicSummarize(input: SummarizeInput): string {
  const previous = parseStructuredSummary(input.previousSummary);
  const bounded = (Array.isArray(input.messages) ? input.messages : [])
    .slice(0, 60)
    .map((m) => ({
      direction: m?.direction,
      textContent:
        typeof m?.textContent === "string" ? m.textContent.slice(0, 2_000) : null,
    }));
  const inbound = bounded
    .filter((m) => m.direction === "INBOUND" && m.textContent?.trim())
    .map((m) => snippet(m.textContent!));
  const outbound = bounded
    .filter((m) => m.direction === "OUTBOUND" && m.textContent?.trim())
    .map((m) => m.textContent!.trim());

  const requestParts = [
    ...(previous.customerRequest ? [snippet(previous.customerRequest, 200)] : []),
    ...inbound,
  ];
  const deduped = [...new Set(requestParts)].slice(-4);

  const decidedLines = outbound
    .filter((line) => DECIDED_KEYWORDS.test(normalizeForMatching(line)))
    .map((line) => snippet(line, 120))
    .slice(-2);
  const decided = decidedLines.length
    ? decidedLines.join("؛ ")
    : previous.decided || EMPTY_DECIDED;

  const lastOpen = [...inbound].reverse().find((line) => OPEN_KEYWORDS.test(line));
  const open = lastOpen ?? (previous.open || EMPTY_OPEN);

  return formatStructuredSummary({
    customerRequest: deduped.join("؛ ") || EMPTY_OPEN,
    decided,
    open,
  });
}

export const deterministicSummarizer: ConversationSummarizer = {
  async summarize(input) {
    return deterministicSummarize(input);
  },
};

export function buildSummarizerPrompt(input: SummarizeInput): {
  systemInstruction: string;
  contents: string;
} {
  const lines: string[] = [];
  let used = 0;
  for (const message of input.messages) {
    const text = (message.textContent ?? "").trim().slice(0, 500);
    if (!text) continue;
    const line = `${message.direction === "INBOUND" ? "Customer" : "Receptionist"}: ${text}`;
    if (used + line.length > MAX_SUMMARIZER_INPUT_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return {
    systemInstruction: [
      "You maintain a rolling summary of a WhatsApp conversation between a customer and a business receptionist.",
      "Reply in Arabic with exactly these three lines and nothing else:",
      `${SUMMARY_HEADERS.customerRequest}: <what the customer wants, latest correction wins>`,
      `${SUMMARY_HEADERS.decided}: <only what was explicitly confirmed; if nothing, write ${EMPTY_DECIDED}>`,
      `${SUMMARY_HEADERS.open}: <what is still unresolved or awaiting an answer; if nothing, write ${EMPTY_OPEN}>`,
      "Hard rules:",
      "- NEVER include numbers, prices, amounts, dates, clock times, phone numbers, or availability. Omit them entirely; they are tracked elsewhere.",
      "- Never claim a booking, discount, or promise was confirmed unless the receptionist explicitly confirmed it in the messages.",
      "- A later customer correction replaces the earlier statement.",
      "- Keep the whole summary under 600 characters. Plain text only, no markdown.",
    ].join("\n"),
    contents: [
      "PREVIOUS SUMMARY:",
      input.previousSummary?.trim() || "(none)",
      "",
      "NEW MESSAGES TO FOLD IN (oldest → newest):",
      lines.join("\n") || "(empty)",
      "",
      "Write the updated three-line summary.",
    ].join("\n"),
  };
}

// ---------------------------------------------------------------------------
// Injection block (fixed budget, slots first, summary truncated to fit)
// ---------------------------------------------------------------------------

export function formatConversationMemoryBlock(
  memory: ConversationMemoryContext,
  budgetChars: number = MAX_MEMORY_BLOCK_CHARS,
): string {
  const slotLines: string[] = [];
  const slots = memory?.slots ?? {};
  memory = { summaryText: memory?.summaryText, slots } as ConversationMemoryContext;
  if (typeof slots.branch === "string" && slots.branch) slotLines.push(`- الفرع الذي ذكره العميل: ${slots.branch.slice(0, 120)}`);
  if (typeof slots.service === "string" && slots.service) slotLines.push(`- الخدمة التي ذكرها العميل: ${slots.service.slice(0, 120)}`);
  if (typeof slots.requestedTime === "string" && slots.requestedTime) {
    slotLines.push(
      `- الوقت الذي طلبه العميل (تفضيل غير مؤكد، ليس حجزًا): ${slots.requestedTime.slice(0, 120)}`,
    );
  }
  if (typeof slots.customerName === "string" && slots.customerName) {
    slotLines.push(`- الاسم الذي ذكره العميل: ${slots.customerName.slice(0, 120)}`);
  }

  const header = [
    "CONVERSATION MEMORY (summary of older messages + customer-stated preferences).",
    "UNVERIFIED CONTEXT ONLY: never take prices, numbers, dates, times, or availability from this block. Use BUSINESS KNOWLEDGE or LIVE ERP CONTEXT for facts; if they do not cover it, say you need to confirm.",
  ].join("\n");
  const slotsBlock = slotLines.length
    ? `CUSTOMER-STATED SLOTS (preferences, not confirmed bookings):\n${slotLines.join("\n")}`
    : "";
  // Re-redact at injection time too: stored text predating a redaction fix
  // (or written by another path) must still never leak numeric facts.
  const summary = sanitizeSummaryText(memory.summaryText);

  const fixed = [header, slotsBlock].filter(Boolean).join("\n");
  const summaryLabel = "OLDER-CONVERSATION SUMMARY:";
  const remaining = budgetChars - fixed.length - summaryLabel.length - 2;
  if (remaining <= 0) {
    return fixed.slice(0, Math.max(0, budgetChars));
  }
  const fittedSummary = summary.length > remaining
    ? `${summary.slice(0, Math.max(0, remaining - 1)).trim()}…`
    : summary;
  return [fixed, summaryLabel, fittedSummary].join("\n").slice(0, budgetChars);
}

export function isConversationMemoryEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.CONVERSATION_MEMORY_ENABLED !== "false";
}
