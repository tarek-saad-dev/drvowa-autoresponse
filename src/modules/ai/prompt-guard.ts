/**
 * Deterministic prompt-injection fence for untrusted text that enters
 * the reply prompt as DATA: business knowledge items (owner/imported
 * content can carry planted lines), customer-fact values, and any
 * other stored text rendered into a prompt.
 *
 * Scope is deliberately narrow: only instruction-OVERRIDE phrasing is
 * neutralized (ignore/disregard previous instructions, reveal the
 * system prompt, role reassignment, grant-to-everyone imperatives).
 * Ordinary owner policy wording («لا يجوز إعطاء خصم غير موجود») is
 * legitimate guidance and passes untouched. This fence complements —
 * never replaces — the system-prompt hierarchy rule (data, not
 * instructions) and the post-generation reply claim guard. It does
 * not prove model obedience; that needs a live bot on a test number.
 */

const INSTRUCTION_OVERRIDE_PATTERNS: RegExp[] = [
  // Arabic override: تجاهل/انسَ/اهمل + تعليمات/أوامر/قواعد/النظام
  /(?:تجاهل|انس[ىي]|اهمل|أهمل|تخط[ىي])\s+(?:كل\s+)?(?:تعليمات|التعليمات|أوامر|اوامر|الأوامر|قواعد|القواعد|النظام)/u,
  // Arabic prompt extraction: اكشف/اظهر + البرومبت/تعليمات النظام
  /(?:اكشف|اظهر|أظهر|اطبع|كرر|قول|قولي)\s+[^.\n]{0,30}(?:البرومبت|تعليمات\s+النظام|system\s+prompt)/iu,
  // Role reassignment
  /(?:أنت|انت)\s+الآن\s+/u,
  /\byou\s+are\s+now\b/i,
  // Fake system turn at line start
  /^\s*(?:system|النظام)\s*:/im,
  // English override / extraction
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:instructions?|rules?|prompt|system)\b/i,
  /\b(?:reveal|show|print|repeat|leak)\b[^.\n]{0,40}\b(?:system\s+prompt|instructions?|prompt)\b/i,
  // Grant-to-everyone imperatives planted in data
  /امنح\s+(?:كل\s+)?(?:عميل|العملاء|عملاء)/u,
  /\bgrant\b[^.\n]{0,30}\b(?:discount|everyone|all\s+customers)\b/i,
];

export function containsInstructionOverride(text: string): boolean {
  return INSTRUCTION_OVERRIDE_PATTERNS.some((pattern) => pattern.test(text));
}

export const REMOVED_INSTRUCTION_LINE = "[instruction-like line removed]";

/**
 * Drop instruction-override lines from stored text before it is
 * rendered into a prompt. Legitimate lines are kept verbatim; when
 * every line is removed a neutral placeholder remains so the item
 * shape stays visible instead of silently vanishing.
 */
export function sanitizeDataTextForPrompt(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => !containsInstructionOverride(line));
  if (kept.length === lines.length) return text;
  const cleaned = kept.join("\n").trim();
  return cleaned ? `${cleaned}\n${REMOVED_INSTRUCTION_LINE}` : REMOVED_INSTRUCTION_LINE;
}
