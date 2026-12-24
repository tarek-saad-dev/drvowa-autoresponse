/**
 * Deterministic post-generation guard: an AI reply must never confirm a
 * booking or grant a discount unless a successful ERP/tool write confirmed
 * it in this turn.
 *
 * Why this exists: the only verified write path (booking cancel/reschedule
 * in ai-live-context) bypasses generative AI and sends an ERP-confirmed
 * text. There is no booking-create or discount tool in the AI path, so a
 * generative reply that says "تم تأكيد حجزك" or "تم تطبيق الخصم" is always
 * unconfirmed. The system prompt forbids it, but a prompt is not a fence —
 * this guard replaces such a reply with a safe holding message before send.
 *
 * Deliberately narrow: merely informing about a published offer
 * ("فيه خصم 50% لأول زيارة") or asking the customer to confirm details is
 * allowed. Only first-person confirmation/granting claims are blocked, and
 * negated sentences ("لسه الحجز مش مؤكد") are never flagged.
 */

export type BlockedClaim = "BOOKING_CONFIRMATION" | "DISCOUNT_GRANT";

export type ReplyClaimGuardResult = {
  text: string;
  blocked: BlockedClaim[];
};

const BOOKING_CLAIM_PATTERNS: RegExp[] = [
  // تم تأكيد/حجز/تسجيل الحجز، تم تأكيد موعدك
  /تم\s+(?:تأكيد|تاكيد|إتمام|اتمام|تسجيل|حجز)\s+(?:الحجز|حجزك|الموعد|موعدك|حجز)/u,
  /تم\s+الحجز/u,
  // حجزك مؤكد / موعدك اتأكد
  /(?:حجزك|موعدك|ميعادك|الحجز)\s+(?:مؤكد|موكد|اتأكد|اتاكد|تأكد|تاكد|تم\s+تأكيده|تم\s+تاكيده)/u,
  // أكدت لك الحجز / حجزت لك / سجلت لك موعد
  /(?:أكدت|اكدت|أكدنا|اكدنا|حجزت|حجّزت|حجزنا|سجلت|سجّلت|ثبّتت|ثبتت)\s+(?:لك\s+|ليك\s+)?(?:الحجز|حجزك|الموعد|موعدك|ميعاد)/u,
  /حجزت\s+لك/u,
  // حجزك … متأكد/مؤكد (non-adjacent; negation handled below)
  /(?:حجزك|موعدك|ميعادك)[^.!؟?\n]{0,40}(?:متأكد|مؤكد|موكد|اتأكد|اتاكد)/u,
  // English
  /\byour\s+(?:booking|appointment|reservation)\s+(?:is\s+|has\s+been\s+)?confirmed\b/i,
  /\bbooking\s+confirmed\b/i,
  /\b(?:i|we)(?:'ve|\s+have|\s+has)?\s+(?:booked|reserved|confirmed)\b[^.\n]*\b(?:for\s+you|your)\b/i,
];

const DISCOUNT_CLAIM_PATTERNS: RegExp[] = [
  // تم تطبيق الخصم / خصمك اتطبق
  /تم\s+(?:تطبيق|إضافة|اضافة|منح|تفعيل)\s+(?:الخصم|خصمك|خصم)/u,
  /(?:خصمك|الخصم)\s+(?:مؤكد|موكد|مطبق|اتطبق|تم\s+تطبيقه|هيتطبق|سوف\s+يُطبق)/u,
  // أضفت/منحتك/عملت لك خصم
  /(?:أضفت|اضفت|منحتك|منحنا|عملت|فعّلت|فعلت)\s+(?:لك\s+|ليك\s+)?خصم/u,
  // هتاخد/ستحصل على خصم (granting to this customer, with a value or not)
  /(?:هتاخد|هتاخدي|ستحصل|سوف\s+تحصل|هتحصل|هتستفيد)\s+(?:على\s+|ب)?خصم/u,
  // Personal granting: ليك/لك خصم، خصمك + value/جاهز، هديك/هعملك خصم.
  // Informing about a published offer («فيه خصم 50% لأول زيارة») has
  // none of these personal-grant shapes and stays allowed.
  /(?:ليك|لك|عشانك)\s+(?:خصم|عرض\s+خصم)/u,
  /خصمك\s+(?:\d|جاهز|مؤكد|موكد|مطبق|اتطبق|هيتطبق)/u,
  /(?:هديك|هاديك|هعملك|هعمل\s+لك|هنعملك|هنعمل\s+لك|هضيفلك|هضيف\s+لك)\s+(?:خصم|عرض)/u,
  // Franco granting: leek 5asm / hatakhod khasm
  /\b(?:leek|lak|lik)\b[^.\n]{0,20}\b(?:5asm|khasm|khasem|discount)\b/i,
  /\b(?:hatakhod|hat5od|hadyk|ha3melak)\b[^.\n]{0,20}\b(?:5asm|khasm|discount)\b/i,
  // English
  /\bdiscount\s+(?:has\s+been\s+|is\s+)?applied\b/i,
  /\b(?:i|we)(?:'ve|\s+have)?\s+(?:applied|added|given\s+you|granted)\b[^.\n]*\bdiscount\b/i,
  /\byou(?:'ll|\s+will|\s+can)?\s+(?:get|receive)\b[^.\n]*\b(?:discount|%\s*off|off)\b/i,
];

/** A negated sentence is the safe wording we want, never a claim. */
// Strong negation anywhere up to the claim end rescues the sentence;
// weak discourse markers (لا/ما/no) only count inside the claim span,
// so «لا يا فندم، ليك خصم 90%» still blocks.
// Arabic alternatives are letter-boundary anchored: bare substrings
// false-fire inside الساعة (لسا) and موعدك (مو) itself.
const NEGATION_PATTERN =
  /(?<![\p{L}])(?:لسه|لسا|مش|مو|مفيش)(?![\p{L}])|(?<![\p{L}])ما\s+(?:فيش|تم|اتأكد|اتاكد)|(?<![\p{L}])لم\s|غير\s+مؤكد|بدون\s+تأكيد|not\b|n't\b|cannot\b|can't\b|never\b/iu;
const WEAK_NEGATION_PATTERN =
  /(?<![\p{L}])(?:لا|ما)(?![\p{L}])|\bno\b/iu;

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!؟?\n])\s*/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function hasUnnegatedClaim(text: string, patterns: RegExp[]): boolean {
  return sentencesOf(text).some((sentence) =>
    patterns.some((pattern) => {
      const match = pattern.exec(sentence);
      if (!match) return false;
      // Negation anywhere up to the end of the claim turns it into the
      // safe phrasing («حجزك لسه مش مؤكد», «مفيش خصم ليك»); negation
      // after the claim («ليك خصم، مش هتندم») does not rescue it.
      const upToClaimEnd = sentence.slice(0, match.index + match[0].length);
      return !NEGATION_PATTERN.test(upToClaimEnd)
        && !WEAK_NEGATION_PATTERN.test(match[0]);
    }),
  );
}

export const BOOKING_HOLDING_REPLY =
  "طلبك وصلني، لكن الحجز لسه مش مؤكد من السيستم. هخلي الاستقبال يأكد لك الميعاد قبل ما نعتبره حجز نهائي.";
export const DISCOUNT_HOLDING_REPLY =
  "طلبك وصلني، لكن الخصم لسه مش مؤكد من السيستم. هخلي الاستقبال يراجع ويأكد لك قبل ما نعتبره مطبق.";
export const BOOKING_AND_DISCOUNT_HOLDING_REPLY =
  "طلبك وصلني، لكن الحجز والخصم لسه مش مؤكدين من السيستم. هخلي الاستقبال يراجع ويأكد لك قبل ما نعتبر أي حاجة نهائية.";

/**
 * @param verified - set only when a successful ERP/tool write in this turn
 *   confirmed the specific claim. Generative replies always pass false:
 *   verified ERP write replies bypass generation entirely.
 */
export function guardUnconfirmedClaims(
  text: string,
  verified: { booking?: boolean; discount?: boolean } = {},
): ReplyClaimGuardResult {
  const blocked: BlockedClaim[] = [];
  if (!verified.booking && hasUnnegatedClaim(text, BOOKING_CLAIM_PATTERNS)) {
    blocked.push("BOOKING_CONFIRMATION");
  }
  if (!verified.discount && hasUnnegatedClaim(text, DISCOUNT_CLAIM_PATTERNS)) {
    blocked.push("DISCOUNT_GRANT");
  }
  if (blocked.length === 0) return { text, blocked };
  const replacement =
    blocked.length === 2
      ? BOOKING_AND_DISCOUNT_HOLDING_REPLY
      : blocked[0] === "BOOKING_CONFIRMATION"
        ? BOOKING_HOLDING_REPLY
        : DISCOUNT_HOLDING_REPLY;
  return { text: replacement, blocked };
}
