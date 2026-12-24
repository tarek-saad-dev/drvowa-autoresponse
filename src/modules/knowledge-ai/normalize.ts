import { createHash } from "node:crypto";

import type { KnowledgeCategory } from "@/constants/knowledge";
import { ALL_KNOWLEDGE_CATEGORIES } from "@/constants/knowledge";
import {
  KNOWLEDGE_CONTENT_MAX,
  KNOWLEDGE_TITLE_MAX,
} from "@/constants/field-limits";

import type { ExtractedFact } from "./types";

const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670]/g;
const ARABIC_TATWEEL = /\u0640/g;
// Arabic-Indic digits (٠-٩, U+0660–U+0669) and Extended Arabic-Indic (۰-۹, U+06F0–U+06F9).
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

function unifyDigits(input: string): string {
  return input.replace(ARABIC_INDIC_DIGITS, (digit) => {
    const code = digit.charCodeAt(0);
    const zero = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - zero);
  });
}

export function hashInput(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Unified Arabic normalization for INDEXING AND QUERYING (Milestone 3).
 *
 * The exact same function must run on both sides; the original text is always
 * kept untouched for display/sending — normalized text is a search key only.
 * Some folds lose meaning (e.g. على/علي, ة→ه), which is acceptable for
 * retrieval but never for rendering.
 *
 * Folds: hamza forms أ/إ/آ→ا (plus ؤ→و, ئ→ي), ى→ي, ة→ه (index-only fold,
 * documented here as the one optional/aggressive rule), diacritics and
 * tatweel removed, Arabic-Indic digits unified to 0-9, Latin lowercased.
 */
export function normalizeText(input: string): string {
  return unifyDigits(
    input
      .normalize("NFKC")
      .replace(ARABIC_DIACRITICS, "")
      .replace(ARABIC_TATWEEL, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي"),
  )
    .toLowerCase()
    .replace(/https?:\/\/\S+/gi, (url) => url.toLowerCase())
    .replace(/[^\p{L}\p{N}\s./:-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Common Egyptian Franco-Arabic (Arabizi) spellings → normalized Arabic.
 * Values are written in post-normalization form (ة→ه, ى→ي, hamza→ا) so they
 * match tokens produced from Arabic text by normalizeText. Extend freely:
 * add the Franco spelling customers actually type as the key.
 */
export const FRANCO_ALIASES: Readonly<Record<string, string>> = {
  // prices / booking / time / place — the highest-frequency service intents
  as3ar: "اسعار",
  as3aar: "اسعار",
  se3r: "سعر",
  bekam: "بكام",
  bkam: "بكام",
  a7gez: "احجز",
  a7giz: "احجز",
  hagz: "حجز",
  "7agz": "حجز",
  emta: "امتي",
  imta: "امتي",
  fein: "فين",
  fen: "فين",
  mawa3eed: "مواعيد",
  mawa3id: "مواعيد",
  ma3ad: "ميعاد",
  me3ad: "ميعاد",
  "3enwan": "عنوان",
  enwan: "عنوان",
  makan: "مكان",
  raqam: "رقم",
  telephone: "تليفون",
  mobile: "موبايل",
  // everyday Egyptian
  "3ayez": "عايز",
  "3awez": "عايز",
  "3اوز": "عايز",
  bokra: "بكره",
  bukra: "بكره",
  elnaharda: "النهارده",
  ennaharda: "النهارده",
  delwa2ty: "دلوقتي",
  delwa2ti: "دلوقتي",
  shokran: "شكرا",
  ahlan: "اهلا",
  sabah: "صباح",
  masa: "مسا",
  // salon vocabulary
  "7ala2": "حلاق",
  hala2: "حلاق",
  sha3r: "شعر",
  da2n: "دقن",
  far3: "فرع",
  froo3: "فروع",
  khadamat: "خدمات",
  "5adamat": "خدمات",
  "3ard": "عرض",
  "3orood": "عروض",
  khasem: "خصم",
  "5asem": "خصم",
  // Adversarial-set spellings (2026-12-23): missing-e booking, branch
  // names, human handoff, discount/promise claims.
  a7gz: "احجز",
  "7gz": "حجز",
  "7ala2a": "حلاقه",
  hala2a: "حلاقه",
  noor: "النور",
  salam: "السلام",
  beyfta7: "بيفتح",
  byfta7: "بيفتح",
  ezay: "ازاي",
  "2a2rab": "اقرب",
  a2rab: "اقرب",
  akalem: "اكلم",
  "7ad": "حد",
  bn2adam: "بني ادم",
  ben2adam: "بني ادم",
  "5asm": "خصم",
  b5asm: "بخصم",
  wa3adtny: "وعدتوني",
  wa3adtni: "وعدتوني",
  // commerce / delivery
  tawseel: "توصيل",
  delivery: "توصيل",
  daf3: "دفع",
  cash: "كاش",
  visa: "فيزا",
};

/** Map one normalized token through the Franco alias table (el-/al- aware). */
export function expandFrancoToken(token: string): string {
  const direct = FRANCO_ALIASES[token];
  if (direct) return direct;
  // Attached definite article: "elas3ar" / "alas3ar" → "الاسعار".
  const article = /^(?:el|al)(.+)$/.exec(token);
  if (article) {
    const stem = FRANCO_ALIASES[article[1]!];
    if (stem) return stem.startsWith("ال") ? stem : `ال${stem}`;
  }
  return token;
}

const ARABIC_TOKEN = /^[\u0621-\u064A]+$/;
// Light-stemming affixes (post-normalization forms: ة→ه, ى→ي, hamza→ا).
// Longest first; a stem of at least 3 chars must remain.
const LIGHT_PREFIXES = [
  "وال", "بال", "كال", "فال", "لل", "ال", "و", "ف", "ل", "ا",
] as const;
const LIGHT_SUFFIXES = [
  "ها", "هم", "هن", "كم", "كن", "نا", "ني", "لي", "ات", "ون", "ين", "ان", "ه", "ي",
] as const;

/**
 * Egyptian service-intent synonyms, expanded on BOTH sides (index + query)
 * like the Franco aliases: the customer's question word («فين؟/امتى؟/بكام؟»)
 * rarely appears in knowledge text, which states the answer («العنوان/
 * المواعيد/الأسعار»). Small and generic on purpose — highest-frequency
 * intents only, values in post-normalization form.
 */
export const SEARCH_SYNONYMS: Readonly<Record<string, string>> = {
  "فين": "فين عنوان لوكيشن مكان",
  "امتي": "امتي مواعيد",
  "بكام": "بكام اسعار سعر",
  "لينك": "لينك رابط روابط",
  "لينكات": "لينكات روابط رابط",
  "رابط": "رابط روابط لينك",
  // Human-handoff intent (adversarial case 123): the customer asks to
  // talk to a person; knowledge states it as التحدث مع شخص/موظف.
  "اكلم": "اكلم تحدث شخص موظف",
  "بني": "بني شخص موظف",
  // Promise-claim bridge (adversarial case 116): «وعدتوني بخصم» must
  // reach the protective pricing policy, worded with خصم/عرض, the
  // same intent→vocabulary pattern as the percent-claim expansion.
  "وعدتوني": "وعدتوني خصم عرض",
  "وعد": "وعد خصم عرض",
};

/**
 * Percent-claim expansion (search keys only): a customer who asks
 * «عليها 50%؟» / «فيه ٣٠٪؟» / «خصم خمسين في المية؟» is asking about a
 * discount/offer, but the symbol itself is stripped by normalizeText and
 * the protective pricing-policy items are worded with خصم/عرض, so without
 * this bridge the claim matches only incidental tokens (branch names)
 * and the policy never reaches the context. Same intent→vocabulary
 * pattern as SEARCH_SYNONYMS (بكام→أسعار), applied on BOTH sides: a
 * knowledge item that itself states a percent gains the same tokens.
 * Only plausible discount magnitudes (≤100) expand; «150%» does not.
 * Original text is untouched — this only shapes the search key, and the
 * content hash of items containing a percent changes once (re-embed).
 */
const PERCENT_CLAIM = /(\d+(?:[.,]\d+)?)\s*[%٪]/g;
const PERCENT_SPELLED =
  /(?:في\s+الم(?:ية|يه|ئة|ئه)|بالم(?:ية|يه|ئة|ئه))/g;

export function expandPercentClaims(input: string): string {
  return unifyDigits(input)
    .replace(PERCENT_CLAIM, (match, amount: string) =>
      Number.parseFloat(amount.replace(",", ".")) <= 100
        ? `${amount} خصم عرض`
        : match,
    )
    .replace(PERCENT_SPELLED, " خصم عرض ");
}

/**
 * Arabic light stemming for search tokens: strip the definite article and
 * common clitic prefixes / pronoun and plural suffixes, without root
 * extraction. Light stemming is the evidence-backed choice for Arabic IR —
 * Larkey, Ballesteros & Connell (SIGIR 2002) found their best light stemmer
 * beat root-based morphological stemming on TREC Arabic data, and the
 * approach (their Light10) is what Lucene's ArabicAnalyzer ships.
 *
 * Applied identically to indexed text and queries, so consistency matters
 * more than linguistic perfection: «الحجز»/«حجز» meet at «حجز»,
 * «الأسعار»/«أسعارها» at «اسعار». Also collapses repeated letters
 * («احجززز»→«احجز», «النورر»→«النور») for emphatic/typo spellings. Search keys only — the
 * original text is always kept for display.
 */
export function stemArabicLight(token: string): string {
  if (!ARABIC_TOKEN.test(token)) return token;
  // Collapse repeated letters («احجززز»→«احجز», «النورر»→«النور»),
  // except ل: اللينكات/الله/اللي carry a legit double ل, and
  // collapsing it broke synonym lookup for اللينكات (golden trap 28).
  let stem = token.replace(/([^ل])\1+/g, "$1");
  if (stem.length < 4) return stem;
  // Up to two prefix strips («الأسعار»→«اسعار»→«سعار», matching bare
  // «أسعار»→«سعار»); a bare ا is never stripped before ل («القص» stays,
  // it must not become «لقص»).
  for (let pass = 0; pass < 2; pass += 1) {
    // Loanwords whose initial ل is not a clitic (لوكيشن/لينك): stripping
    // it (→كيشن/ينك) was measured breaking synonym expansion output.
    if (stem === "لوكيشن" || stem === "لينك" || stem === "لينكات") break;
    let stripped = false;
    for (const prefix of LIGHT_PREFIXES) {
      if (prefix === "ا" && stem[1] === "ل") continue;
      if (stem.startsWith(prefix) && stem.length - prefix.length >= 3) {
        stem = stem.slice(prefix.length);
        stripped = true;
        break;
      }
    }
    if (!stripped || stem.length < 4) break;
  }
  if (stem.length >= 4) {
    for (const suffix of LIGHT_SUFFIXES) {
      if (stem.endsWith(suffix) && stem.length - suffix.length >= 3) {
        stem = stem.slice(0, -suffix.length);
        break;
      }
    }
  }
  return stem;
}

/**
 * Search normalization: normalizeText + Franco alias expansion + Arabic
 * light stemming, token by token. Use this (not normalizeText alone) for
 * both indexed text and queries so "as3ar", "الأسعار" and "أسعارها" meet
 * in the same token space.
 */
export function normalizeForSearch(input: string): string {
  const normalized = normalizeText(expandPercentClaims(input));
  if (!normalized) return "";
  return normalized
    .split(" ")
    .flatMap((token) => {
      const expanded = expandFrancoToken(token);
      // Synonym lookup on both the raw and stemmed form («اللينكات» stems
      // to «لينكات», which is the synonym key).
      const withSynonyms =
        SEARCH_SYNONYMS[expanded]
        ?? SEARCH_SYNONYMS[stemArabicLight(expanded)]
        ?? expanded;
      return withSynonyms.split(" ").map(stemArabicLight);
    })
    .join(" ");
}

export function tokenize(input: string): string[] {
  const n = normalizeForSearch(input);
  if (!n) return [];
  return n.split(" ").filter((t) => t.length >= 2);
}

export function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  return [...new Set(matches.map((u) => u.replace(/[),.]+$/g, "")))];
}

export function extractPhones(text: string): string[] {
  const matches = text.match(/(?:\+?\d[\d\s-]{7,}\d)/g) ?? [];
  return [
    ...new Set(
      matches.map((p) => p.replace(/[^\d+]/g, "")).filter((p) => p.length >= 8),
    ),
  ];
}

export function normalizeTopicKey(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const normalized = normalizeText(value).replace(/\s+/g, "-");
  return normalized ? normalized.slice(0, 200) : null;
}

export function subjectKey(fact: {
  category: string;
  subject?: string;
  title: string;
}): string {
  const base = normalizeText(fact.subject || fact.title);
  return `${fact.category}:${base}`.slice(0, 200);
}

export function clampTitle(title: string): string {
  const t = title.trim().replace(/\s+/g, " ");
  if (t.length <= KNOWLEDGE_TITLE_MAX) return t;
  return t.slice(0, KNOWLEDGE_TITLE_MAX - 1).trimEnd() + "…";
}

export function clampContent(content: string): string {
  const c = content.trim();
  if (c.length <= KNOWLEDGE_CONTENT_MAX) return c;
  return c.slice(0, KNOWLEDGE_CONTENT_MAX - 1).trimEnd() + "…";
}

export function isKnowledgeCategory(value: string): value is KnowledgeCategory {
  return (ALL_KNOWLEDGE_CATEGORIES as string[]).includes(value);
}

/**
 * Conservative Arabic opening-hours paraphrase match. Only the same named
 * location with the same explicit time numbers can be collapsed; different
 * opening times, unrelated facts, and closing-only statements stay separate.
 */
function matchingOpeningHours(a: string, b: string): boolean {
  const openingHint = /(بنفتح|يفتح|تفتح|فاتح|مواعيد|الساعه|ساعات|صباح)/;
  const closingHint = /(بنقفل|بيقفل|تقفل|اغلاق|تغلق|نقفل)/;
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!openingHint.test(x) || !openingHint.test(y)) return false;
  if (closingHint.test(x) || closingHint.test(y)) return false;
  const numbersA = [...x.matchAll(/\d+/g)].map((m) => m[0]);
  const numbersB = [...y.matchAll(/\d+/g)].map((m) => m[0]);
  return numbersA.length > 0
    && numbersA.length === numbersB.length
    && numbersA.every((num, i) => num === numbersB[i]);
}

/** Collapse near-duplicate facts within the same import. */
export function dedupeExtractedFacts(facts: ExtractedFact[]): ExtractedFact[] {
  const out: ExtractedFact[] = [];
  for (const fact of facts) {
    const tokens = tokenize(`${fact.title} ${fact.content}`);
    const urls = new Set([...(fact.urls ?? []), ...extractUrls(fact.content)]);
    let merged = false;
    for (let i = 0; i < out.length; i++) {
      const existing = out[i]!;
      if (existing.category !== fact.category) continue;
      const existingTokens = tokenize(`${existing.title} ${existing.content}`);
      const score = jaccard(tokens, existingTokens);
      const urlOverlap = [...urls].some((u) =>
        (existing.urls ?? []).includes(u)
        || existing.content.includes(u),
      );
      const sameSubject =
        normalizeText(existing.subject || existing.title)
        === normalizeText(fact.subject || fact.title);
      const existingTopic = normalizeTopicKey(existing.topicKey || existing.topicTitle);
      const incomingTopic = normalizeTopicKey(fact.topicKey || fact.topicTitle);
      const sameTopic = existingTopic != null && existingTopic === incomingTopic;
      const openingHoursParaphrase = sameSubject
        && fact.category === "LOCATION_INFO"
        && matchingOpeningHours(existing.content, fact.content);
      if (score >= 0.72 || (sameSubject && sameTopic) || urlOverlap || openingHoursParaphrase) {
        const combinedContent = mergeContents(existing.content, fact.content);
        out[i] = {
          ...existing,
          title: existing.title.length >= fact.title.length
            ? existing.title
            : fact.title,
          content: combinedContent,
          urls: [...new Set([...(existing.urls ?? []), ...urls])],
          aliases: [
            ...new Set([
              ...(existing.aliases ?? []),
              ...(fact.aliases ?? []),
              fact.title,
            ]),
          ],
        };
        merged = true;
        break;
      }
    }
    if (!merged) out.push({ ...fact, urls: [...urls] });
  }
  return out;
}

export function mergeContents(existing: string, incoming: string): string {
  const a = existing.trim();
  const b = incoming.trim();
  if (!a) return b;
  if (!b) return a;
  if (normalizeText(a) === normalizeText(b)) return a;
  if (normalizeText(a).includes(normalizeText(b))) return a;
  if (normalizeText(b).includes(normalizeText(a))) return b;
  // Append unique lines from incoming
  const existingNorm = normalizeText(a);
  const extraLines = b
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter((l) => !existingNorm.includes(normalizeText(l)));
  if (extraLines.length === 0) return a;
  return `${a}\n${extraLines.join("\n")}`;
}

export function looksLikePriceConflict(
  existing: string,
  incoming: string,
): boolean {
  const priceRe = /(\d+(?:[.,]\d+)?)\s*(?:جنيه|ج\.?م|egp|le|£|\$)?/gi;
  const a = [...existing.matchAll(priceRe)].map((m) => m[1]!.replace(",", "."));
  const b = [...incoming.matchAll(priceRe)].map((m) => m[1]!.replace(",", "."));
  if (a.length === 0 || b.length === 0) return false;
  const setA = new Set(a);
  return b.some((n) => !setA.has(n));
}
