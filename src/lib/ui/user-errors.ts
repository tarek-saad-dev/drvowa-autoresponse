/**
 * Maps API / domain error codes and technical messages to Arabic product copy.
 * Never surfaces EXTERNAL_GATE_*, PLAN_*, SQL, or runtime internals to customers.
 */

const CODE_MESSAGES: Record<string, string> = {
  PLAN_KNOWLEDGE_LIMIT:
    "وصلتَ إلى الحد الأقصى للمعلومات النشطة في خطتك. عطّل معلومة أخرى أو رقِّ خطتك لاحقاً.",
  PLAN_AGENT_LIMIT: "وصلتَ إلى الحد الأقصى لموظفي الاستقبال في خطتك.",
  PLAN_WHATSAPP_CONNECTION_LIMIT:
    "وصلتَ إلى الحد الأقصى لاتصالات واتساب في خطتك.",
  PLAN_AI_QUOTA_EXCEEDED:
    "استهلكتَ حد ردود الذكاء الاصطناعي لهذا الشهر. يتجدد الحد مع بداية الفترة التالية.",
  PLAN_WHATSAPP_OUTBOUND_QUOTA_EXCEEDED:
    "استهلكتَ حد رسائل واتساب الصادرة لهذا الشهر.",
  PLAN_SUBSCRIPTION_INACTIVE:
    "الاشتراك غير نشط حالياً. راجع صفحة الخطة أو تواصل مع الدعم.",
  RATE_LIMITED: "محاولات كثيرة. انتظر لحظات ثم أعد المحاولة.",
  AI_UNAVAILABLE: "تحليل المعرفة غير متاح حالياً. حاول لاحقاً.",
  AI_TIMEOUT: "استغرق التحليل وقتاً أطول من المتوقع. حاول مرة أخرى بنص أقصر.",
  AI_FAILED: "تعذر تحليل المعلومات الآن. حاول مرة أخرى.",
  INPUT_TOO_LONG: "النص أطول من الحد المسموح. اختصر ثم أعد المحاولة.",
  TOO_MANY_FACTS:
    "المعلومات كثيرة جداً دفعة واحدة. قسّم النص على أكثر من مرة ثم أعد التحليل.",
  STALE_PROPOSAL: "تغيرت المعرفة الحالية. أعد التحليل ثم اعتمد من جديد.",
  UNRESOLVED_CONFLICT: "هناك تعارضات تحتاج اختيارك قبل الاعتماد.",
  EMPTY_INPUT: "اكتب أو الصق معلومات النشاط أولاً.",
  EMPTY_MESSAGE: "اكتب رسالة قبل الإرسال.",
  MESSAGE_TOO_LONG: "الرسالة طويلة جداً. اختصر النص ثم أعد المحاولة.",
  INVALID_IDEMPOTENCY_KEY: "تعذر إرسال الرسالة. أعد المحاولة.",
  DESTINATION_UNAVAILABLE:
    "لا يمكن الإرسال لهذا الرقم حالياً. تحقق من بيانات المحادثة.",
  ACCOUNT_KEY_MISSING:
    "واتساب غير جاهز للإرسال. اربط واتساب من صفحة الاتصال ثم أعد المحاولة.",
  MULTI_ACCOUNT_DISABLED:
    "ربط واتساب غير متاح مؤقتاً. حاول مرة أخرى بعد قليل.",
  RUNTIME_NOT_CONFIGURED:
    "ربط واتساب غير متاح مؤقتاً. حاول مرة أخرى بعد قليل.",
  RUNTIME_TOKEN_MISSING:
    "ربط واتساب غير متاح مؤقتاً. حاول مرة أخرى بعد قليل.",
  SERVICE_NOT_AVAILABLE:
    "الخدمة غير متاحة مؤقتاً. حاول مرة أخرى بعد قليل.",
  NOT_READY: "واتساب غير متصل بعد. أكمل الربط ثم أعد المحاولة.",
  RUNTIME_TIMEOUT: "بدء اتصال واتساب استغرق وقتًا أطول. تحقق من حالة الاتصال قبل إعادة المحاولة.",
  RUNTIME_UNAVAILABLE: "خدمة اتصال واتساب غير متاحة حاليًا. حاول بعد قليل أو تواصل مع الدعم.",
  WHATSAPP_SESSION_CONFLICT: "فيه جلسة اتصال تانية بتستخدم الرقم داخل النظام. تواصل مع الدعم لحل التعارض بدون حذف الجلسة.",
  WORKER_STOP_PENDING: "الاتصال السابق لسه بيقف. تحقق من الحالة قبل إعادة الربط.",
  WHATSAPP_TEMPORARILY_DISABLED: "ربط واتساب غير متاح مؤقتًا. تواصل مع الدعم لو المشكلة مستمرة.",
  ACCOUNT_UNLINK_BUSY: "فيه إجراء اتصال شغّال دلوقتي. تحقق من الحالة وجرب تاني.",
  UNLINK_SEND_BUSY: "فيه رسائل لسه بتتبعت. جرب فك الربط بعد انتهاء الإرسال.",
  UNLINK_SESSION_UNAVAILABLE: "مش قادرين نأكد فك الربط حاليًا. استعد الاتصال أو احذف الجهاز المرتبط من واتساب ثم أعد المحاولة.",
  UNLINK_FAILED: "تعذر تأكيد فك الربط. تحقق من حالة الاتصال قبل إعادة المحاولة.",
  WHATSAPP_START_FAILED: "تعذر تشغيل اتصال واتساب. جرّب إعادة الربط أو تواصل مع الدعم لو المشكلة مستمرة.",
  PAIRING_PHONE_INVALID: "رقم الهاتف غير صالح. اكتب رقم واتساب كامل بكود الدولة، من غير صفر البداية.",
  PAIRING_ALREADY_REGISTERED: "فيه جلسة واتساب مسجلة أصلًا للاتصال ده، فمش محتاج كود ربط. تحقق من حالة الاتصال، ولو عايز تبدأ من جديد افصل الربط الحالي الأول.",
  PAIRING_CODE_EXPIRED: "انتهت صلاحية الكود. اطلب كود جديد وحاول تاني.",
  PAIRING_CODE_FAILED: "تعذر توليد كود الربط. جرّب كود جديد أو استخدم QR.",
  PAIRING_RATE_LIMITED: "محاولات كتير في وقت قصير. استنى شوية قبل ما تطلب كود جديد.",
  CHANGE_NUMBER_INVALID: "رقم الهاتف غير صالح. اكتب الرقم الدولي كاملًا بكود الدولة، من غير صفر البداية.",
  CHANGE_NUMBER_CONFIRM_REQUIRED: "لازم تأكد تغيير الرقم صراحة قبل التنفيذ.",
  CHANGE_NUMBER_OWNER_ONLY: "تغيير رقم واتساب متاح لمالك النشاط فقط.",
  CHANGE_NUMBER_SAME: "ده نفس الرقم المربوط حاليًا. اكتب رقمًا مختلفًا.",
  CHANGE_NUMBER_IN_USE: "الرقم ده مستخدم في نشاط آخر داخل النظام.",
  CHANGE_NUMBER_PAIRING_IN_PROGRESS: "فيه ربط شغّال دلوقتي. أكّد إلغاء الربط الجاري الأول.",
  CHANGE_NUMBER_IN_PROGRESS: "فيه تغيير رقم شغّال دلوقتي. استنى لحد ما يخلص.",
  CHANGE_NUMBER_PURGE_FAILED: "تعذر تطهير جلسة الرقم القديم من المشغّل. تحقق من حالة الاتصال وحاول تاني.",
  CHANGE_NUMBER_PAIRING_FAILED: "الجلسة القديمة اتفكت، لكن بدء ربط الرقم الجديد تعذر. حاول الربط تاني أو ارجع للرقم القديم.",
};

const TECHNICAL_PATTERNS: RegExp[] = [
  /\bEXTERNAL_GATE[_A-Z0-9]*\b/i,
  /\bPLAN_[A-Z0-9_]+\b/,
  /\bQUOTA_EXCEEDED\b/i,
  /\bMULTI_ACCOUNT_DISABLED\b/i,
  /\bSERVICE_NOT_AVAILABLE\b/i,
  /\bBusinessID\b/i,
  /\baccountKey\b/i,
  /\bReservationKey\b/i,
  /\bLeaseVersion\b/i,
  /\bSQL\b/i,
  /database/i,
  /stack/i,
  /ECONNREFUSED/i,
  /mssql/i,
  /invalid column name/i,
  /invalid object name/i,
  /cannot insert the value null/i,
  /violation of .* constraint/i,
  /failed to cancel/i,
  /request timeout/i,
  /ETIMEOUT/i,
  /tedious/i,
];

function looksTechnical(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(t)) return true;
  return TECHNICAL_PATTERNS.some((re) => re.test(t));
}

export function mapUserFacingError(
  input: {
    error?: string | null;
    code?: string | null;
    errorCode?: string | null;
    message?: string | null;
  } | null | undefined,
  fallback = "تعذر إتمام العملية. حاول مرة أخرى.",
): string {
  const code = (input?.code || input?.errorCode || "").trim();
  if (code && CODE_MESSAGES[code]) {
    return CODE_MESSAGES[code];
  }

  const raw = (input?.error || input?.message || "").trim();
  if (raw && CODE_MESSAGES[raw]) {
    return CODE_MESSAGES[raw];
  }
  if (raw && !looksTechnical(raw)) {
    // Prefer Arabic / already-human messages from the API.
    return raw;
  }

  // Common English API messages → Arabic
  const lower = raw.toLowerCase();
  if (lower.includes("whatsapp channel connection not found")) {
    return "اربط واتساب أولاً قبل تفعيل الرد الآلي.";
  }
  if (lower.includes("whatsapp must be connected")) {
    return "اربط واتساب أولاً قبل تفعيل الرد الآلي.";
  }
  if (lower.includes("inactive agent")) {
    return "اختر موظف استقبال نشطاً قبل تفعيل الرد الآلي.";
  }
  if (lower.includes("knowledge item not found")) {
    return "عنصر المعرفة غير موجود.";
  }
  if (lower.includes("not found")) {
    return "العنصر غير موجود أو لم يعد متاحاً.";
  }
  if (lower.includes("validation") || lower.includes("invalid json")) {
    return "تحقق من الحقول المدخلة ثم أعد المحاولة.";
  }
  if (lower.includes("unauthorized") || lower.includes("session")) {
    return "انتهت الجلسة. سجّل الدخول من جديد.";
  }
  if (lower.includes("forbidden") || lower.includes("access denied")) {
    return "لا تملك صلاحية تنفيذ هذا الإجراء.";
  }
  if (lower.includes("database") || lower.includes("unavailable")) {
    return "الخدمة غير متاحة مؤقتاً. حاول مرة أخرى بعد قليل.";
  }

  return fallback;
}

export function mapFetchError(
  responseOk: boolean,
  data: unknown,
  fallback?: string,
): string | null {
  if (responseOk) return null;
  const body = (data ?? {}) as {
    error?: string;
    code?: string;
    errorCode?: string;
    message?: string;
  };
  return mapUserFacingError(body, fallback);
}
