"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { InboxCrmPanel } from "@/components/dashboard/crm/inbox-crm-panel";
import { useInboxChrome } from "@/components/dashboard/inbox-chrome";
import { DrvoLoading } from "@/components/ui/drvo-loading";
import { messageBodyDisplay } from "@/lib/ui/labels";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import { BrandImage } from "@/components/ui/brand-image";
import { contactDisplay, maskPhone } from "@/lib/ui/format";
import type { AiReplyHealth, AiReplyHealthReason } from "@/types/domain";

export type ConversationAiMode = "AUTO" | "HUMAN_PAUSED" | "SAFETY_PAUSED";
type InboxFilter = "ALL" | "UNREAD" | "HUMAN" | "FOLLOW_UP" | "REVIEW" | "AUTO" | "ARCHIVED" | "PINNED";
type GlyphName =
  | "chat" | "back" | "search" | "refresh" | "settings" | "bot"
  | "book" | "send" | "info" | "close" | "check" | "alert"
  | "chevron" | "menu" | "home" | "spark" | "arrow-down" | "user" | "pin" | "sent";

type ConversationCursor = { beforeAt: string; beforeId: string };
type Counts = { total: number; unread: number; followUp?: number; review?: number };

export type ConversationRow = {
  conversationId: string;
  contactExternalKey: string;
  contactDisplayName: string | null;
  contactPhoneNormalized: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: "INBOUND" | "OUTBOUND" | null;
  lastMessageAtUtc: string | null;
  isArchived?: boolean;
  isPinned?: boolean;
  status: string;
  aiMode: ConversationAiMode;
  aiPauseReason: string | null;
  hasOpenEscalation?: boolean;
  followUpPhase?: string | null;
  awaitingHumanReply?: boolean;
  aiReplyHealth: AiReplyHealth | null;
  unread: boolean;
};

type MessageRow = {
  messageId: string;
  direction: "INBOUND" | "OUTBOUND";
  contentType: string;
  textContent: string | null;
  providerMessageId?: string;
  deliveryEvidence?: "DELIVERED" | "UNCONFIRMED" | "UNKNOWN";
  mediaMimeType?: string | null;
  mediaFileName?: string | null;
  mediaSizeBytes?: number | null;
  mediaAvailable?: boolean;
  quotedProviderMessageId?: string | null;
  isHistorical?: boolean;
  origin: "CUSTOMER" | "AI" | "HUMAN" | "SYSTEM" | "UNKNOWN";
  actorUserId: string | null;
  actorName: string | null;
  providerTimestampUtc: string | null;
  receivedAtUtc: string;
  createdAtUtc: string;
};

type InboxJobResult = {
  jobId: string;
  status: "PENDING" | "PROCESSING" | "SENT" | "SKIPPED" | "FAILED" | "COALESCED";
  errorCode: string | null;
  createdAtUtc: string;
  notBeforeUtc: string;
  completedAtUtc: string | null;
  hasOutboundProviderMessage: boolean;
};

/** Worker reason codes must never be mistaken for a successful WhatsApp send. */
export function aiDeliveryNotice(job: InboxJobResult | null, now: number = Date.now()): string {
  if (!job) return "لسه مفيش محاولة رد مسجلة للمحادثة.";
  if (job.status === "SENT") return "تم إرسال رد الموظف الذكي على واتساب وتسجيله في المحادثة.";
  if (job.status === "PENDING" || job.status === "PROCESSING") {
    const started = new Date(job.createdAtUtc).getTime();
    const stalled = Number.isFinite(started) && now - started > 120_000;
    return stalled
      ? "الرد لسه " + (job.status === "PENDING" ? "في قائمة الانتظار" : "قيد المعالجة") + " من أكتر من دقيقتين. محتاج مراجعة حالة خدمة الرد الذكي."
      : job.status === "PENDING"
        ? "تمت جدولة الرد، ومستني خدمة الرد الذكي تستلمه. لم يُرسل بعد."
        : "الموظف الذكي بيجهّز الرد أو بيحاول إرساله. لم يتأكد الإرسال بعد.";
  }
  const reason = (job.errorCode ?? "").toUpperCase();
  const hints: Record<string, string> = {
    AI_DISABLED: "الرد التلقائي متوقف في الإعدادات",
    AI_DISABLED_BEFORE_SEND: "الرد التلقائي اتوقف قبل الإرسال",
    AGENT_NOT_AVAILABLE: "الموظف الذكي غير متاح",
    DESTINATION_UNAVAILABLE: "رقم العميل غير متاح للإرسال",
    HUMAN_TAKEOVER_BEFORE_SEND: "المحادثة رجعت لموظف بشري قبل الإرسال",
    CONVERSATION_SAFETY_PAUSED: "تم إيقاف المحادثة لأسباب أمان",
    STALE_CONVERSATION_ACTIVATION: "تم منع Job قديم بسبب توقيت استئناف البوت",
    STALE_ACTIVATION: "الرد أقدم من تفعيل الموظف الذكي",
    LOOP_GUARD_ACTIVE: "منع التكرار أوقف الإرسال",
    NOT_READY: "اتصال واتساب مش جاهز",
    LOGGED_OUT: "واتساب محتاج إعادة اتصال",
    NOT_STARTED: "WhatsApp Runtime مش شغال",
    ACCOUNT_KEY_MISSING: "إعدادات حساب واتساب ناقصة",
    SEND_FAILED: "واتساب رفض إرسال الرسالة",
    GEMINI_EMPTY: "الموظف الذكي رجّع ردًا فارغًا",
    GEMINI_FAILED: "توليد الرد فشل",
    QUOTA_EXCEEDED: "حصة الردود خلصت",
  };
  const detail = hints[reason]
    ?? (reason.startsWith("GEMINI_") ? "توليد الرد فشل"
      : reason.includes("QUOTA") || reason.startsWith("PLAN_") ? "حصة الباقة لا تسمح بالإرسال"
      : reason.startsWith("OUTBOUND_RESULT_UNKNOWN") ? "نتيجة الإرسال غير مؤكدة؛ ممنوع إعادة الإرسال تلقائيًا"
      : reason ? "سبب التوقف: " + reason : "السبب غير معروف");
  return job.status === "COALESCED"
    ? "تم دمج الطلب في Job آخر، ولم يتأكد إرسال هذا الطلب."
    : "الرد لم يتم إرساله. " + detail + " (" + job.status + ").";
}

type MessageCursor = {
  beforeAt: string;
  beforeCreatedAt: string;
  beforeMessageId: string;
};

const LIST_PAGE_SIZE = 60;
const MESSAGE_PAGE_SIZE = 100;
const LIST_POLL_MS = 12_000;
const THREAD_POLL_MS = 5_000;

const shapes: Record<GlyphName, ReactNode> = {
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  chat: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.3 0-2.5-.3-3.6-.9L4 20l1.6-4.8A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 10h8M8 13h5" /></>,
  back: <><path d="m9 18 6-6-6-6" /></>,
  search: <><circle cx="10.7" cy="10.7" r="6.5" /><path d="m16 16 4.2 4.2" /></>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5 9a7.7 7.7 0 0 1 12.5-2.2L20 12M4 12l2.5 5.2A7.7 7.7 0 0 0 19 15" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.7l.1.1-2 2-.1-.1a1.6 1.6 0 0 0-1.7-.3 1.6 1.6 0 0 0-1 1.4V20h-3v-.2a1.6 1.6 0 0 0-1-1.4 1.6 1.6 0 0 0-1.7.3l-.1.1-2-2 .1-.1a1.6 1.6 0 0 0 .3-1.7 1.6 1.6 0 0 0-1.4-1H6v-3h.2a1.6 1.6 0 0 0 1.4-1 1.6 1.6 0 0 0-.3-1.7l-.1-.1 2-2 .1.1a1.6 1.6 0 0 0 1.7.3 1.6 1.6 0 0 0 1-1.4V5h3v.2a1.6 1.6 0 0 0 1 1.4 1.6 1.6 0 0 0 1.7-.3l.1-.1 2 2-.1.1a1.6 1.6 0 0 0-.3 1.7 1.6 1.6 0 0 0 1.4 1h.2v3h-.2a1.6 1.6 0 0 0-1.4 1Z" transform="translate(-1 -1)" /></>,
  bot: <><rect x="4" y="7" width="16" height="13" rx="4" /><path d="M12 7V4m-2 0h4M8.5 13h.1m7 0h.1M9 17h6" /></>,
  book: <><path d="M5 4h14v15H8a3 3 0 0 0-3 3V4Zm0 15a3 3 0 0 1 3-3h11" /><path d="M9 9h6M9 12h6" /></>,
  send: <><path d="m3 11 18-8-8 18-2-8-8-2Z" /><path d="m11 13 10-10" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  check: <><path d="m5 12 4 4L19 6" /></>,
  alert: <><path d="M12 3 2 21h20L12 3Z" /><path d="M12 9v5m0 3h.01" /></>,
  chevron: <><path d="m9 6 6 6-6 6" /></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  home: <><path d="m3 11 9-8 9 8v10H3V11Z" /><path d="M9 21v-7h6v7" /></>,
  spark: <><path d="m12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2Z" /></>,
  "arrow-down": <><path d="M12 4v16m-6-6 6 6 6-6" /></>,
  pin: <><path d="M15 3 21 9l-3.5 1.5-2.5 5-2 2-6.5-6.5 2-2 5-2L15 3Z" /><path d="m9 15-6 6" /></>,
  sent: <><path d="M17 17 7 7M16 7H7v9" /></>,
};

function Glyph({
  name, size = 20, className = "",
}: { name: GlyphName; size?: number; className?: string }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" className={className}
    >{shapes[name]}</svg>
  );
}

function contactLabel(c: ConversationRow): string {
  // Title is the saved name or a plain "عميل" — raw phones/LIDs are shown
  // only masked, as a secondary line (see contactPhoneLabel).
  return contactDisplay(c.contactDisplayName, c.contactPhoneNormalized).title;
}

function contactPhoneLabel(c: ConversationRow): string | null {
  if (c.contactPhoneNormalized) return maskPhone(c.contactPhoneNormalized);
  const matched = /^(\d{7,})@/i.exec(c.contactExternalKey);
  return matched ? maskPhone(matched[1]) : null;
}

function contactInitial(c: ConversationRow): string | null {
  const name = c.contactDisplayName?.trim();
  // Phone numbers and WhatsApp LIDs have no meaningful first-letter avatar.
  return name && /^[\p{L}]/u.test(name) ? Array.from(name)[0]!.toUpperCase() : null;
}

function avatarTone(key: string) {
  // Avatar variation stays within the semantic palette, instead of
  // creating five unrelated fixed color schemes in light/dark modes.
  const colors = [
    "bg-primary/10 text-primary",
    "bg-secondary text-secondary-foreground",
    "bg-surface text-foreground",
    "bg-card text-muted-foreground ring-1 ring-border",
    "bg-primary/5 text-primary",
  ];
  let hash = 0;
  for (const c of key) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  return colors[Math.abs(hash) % colors.length];
}

function timeLabel(iso: string | null, short = false): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "أمس";
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", short ? { day: "numeric", month: "numeric" } : { day: "numeric", month: "short" }).format(date);
}

function messageClock(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" :
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

export function outboundEvidenceLabel(value: MessageRow["deliveryEvidence"]) {
  return value==="DELIVERED" ? "تم التسليم" : value==="UNCONFIRMED" ? "لم يتأكد التسليم بعد" : "التسليم غير مؤكد";
}

export function outboundEvidenceHint(value: MessageRow["deliveryEvidence"]) {
  return value === "DELIVERED"
    ? "واتساب أكّد تسليم الرسالة."
    : "مش متأكدين إن الرسالة وصلت. راجع المحادثة على واتساب قبل ما تبعتها تاني عشان ما تتكررش.";
}

function messageDayKey(m: MessageRow) {
  const d = new Date(m.providerTimestampUtc || m.receivedAtUtc || m.createdAtUtc);
  return d.toDateString();
}

function messageDay(m: MessageRow) {
  const d = new Date(m.providerTimestampUtc || m.receivedAtUtc || m.createdAtUtc);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "اليوم";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "أمس";
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric" }).format(d);
}

const FAILURES: Partial<Record<AiReplyHealthReason, string>> = {
  AI_DISABLED: "الرد الآلي غير مفعّل للرقم ده.",
  WORKER_STALLED: "الموظف الذكي متأخر في معالجة الرسالة.",
  NOT_SCHEDULED: "آخر رسالة لم يتم جدولتها للرد.",
  UNSUPPORTED_CONTENT: "الرسالة محتاجة متابعة بشرية لأنها مش نص.",
  AI_GENERATION_FAILED: "تعذر تجهيز الرد من الموظف الذكي.",
  WHATSAPP_SEND_FAILED: "تعذر إرسال الرد على واتساب.",
  QUOTA_EXCEEDED: "حد الاستخدام الحالي للردود انتهى.",
  AGENT_UNAVAILABLE: "الموظف الذكي غير متاح حاليًا.",
  DESTINATION_UNAVAILABLE: "رقم العميل غير متاح للإرسال.",
  LOOP_GUARD: "الرد متوقف مؤقتًا لمنع التكرار.",
  UNKNOWN: "آخر رسالة لم يتم الرد عليها.",
};

export function conversationStatus(c: ConversationRow): {
  label: string; detail: string; color: string; dot: string; attention: boolean;
} {
  if (c.aiMode==="HUMAN_PAUSED" && c.awaitingHumanReply) return {
    label:"ينتظر ردك",detail:"وصلت رسالة جديدة بعد آخر رد من الفريق.",
    color:"text-warning",
    dot:"bg-warning",attention:true,
  };
  if (c.hasOpenEscalation) return c.followUpPhase === "IN_PROGRESS"
    ? {
      label: "جاري التعامل", detail: "المسؤول بدأ المتابعة",
      color: "text-info",
      dot: "bg-info", attention: false,
    }
    : {
      label: c.followUpPhase === "WAITING_CUSTOMER" ? "بانتظار العميل" : "بحاجة لمراجعتك",
      detail: c.followUpPhase === "WAITING_CUSTOMER" ? "الفريق رد ومستني العميل." : "فيه متابعة مفتوحة مع الفريق.",
      color: "text-warning",
      dot: "bg-warning", attention: c.followUpPhase !== "WAITING_CUSTOMER",
    };
  if (c.aiMode === "SAFETY_PAUSED") return {
    label: "بحاجة لمراجعتك", detail: "الرد الآلي متوقف للأمان؛ راجع الرسائل قبل تشغيله.",
    color: "text-destructive",
    dot: "bg-destructive", attention: true,
  };
  if (c.aiMode === "HUMAN_PAUSED") return {
    label: "مع الفريق", detail: "الفريق مسؤول عن المحادثة؛ مفيش رد جديد منتظر",
    color: "text-info",
    dot: "bg-info", attention: false,
  };
  const health = c.aiReplyHealth;
  if (health?.state === "DISABLED" || health?.reason === "AI_DISABLED") return {
    label: "الرد الآلي متوقف", detail: "الرد التلقائي غير مفعّل لهذا الرقم. تقدر ترد بنفسك أو تراجع الإعدادات.",
    color: "text-muted-foreground", dot: "bg-muted-foreground", attention: false,
  };
  if (health?.state === "FAILED") return {
    label: "بحاجة لمراجعتك", detail: FAILURES[health.reason ?? "UNKNOWN"] ?? FAILURES.UNKNOWN!,
    color: "text-destructive",
    dot: "bg-destructive", attention: true,
  };
  if (health?.state === "REPLYING") return {
    label: "بيجهّز رد", detail: "الموظف الذكي بيجهّز الرد",
    color: "text-info",
    dot: "bg-info", attention: false,
  };
  return {
    label: "الرد الآلي مفعّل", detail: "الموظف الذكي مسموح له بالرد على الرسائل الجديدة.",
    color: "text-success",
    dot: "bg-success", attention: false,
  };
}

function sortRows(rows: ConversationRow[]) {
  return [...rows].sort((a, b) => {
    const da = new Date(a.lastMessageAtUtc ?? 0).getTime();
    const db = new Date(b.lastMessageAtUtc ?? 0).getTime();
    return db - da || b.conversationId.localeCompare(a.conversationId);
  });
}

export function serializeConversations(rows: Array<{
  conversationId: string;
  contactExternalKey: string;
  contactDisplayName: string | null;
  contactPhoneNormalized: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: "INBOUND" | "OUTBOUND" | null;
  lastMessageAtUtc: string | Date | null;
  isArchived?: boolean;
  isPinned?: boolean;
  status: string;
  aiMode?: ConversationAiMode | null;
  aiPauseReason?: string | null;
  hasOpenEscalation?: boolean;
  followUpPhase?: string | null;
  awaitingHumanReply?: boolean;
  aiReplyHealth?: AiReplyHealth | null;
  unread?: boolean;
}>): ConversationRow[] {
  return rows.map(c => ({
    conversationId: c.conversationId,
    contactExternalKey: c.contactExternalKey,
    contactDisplayName: c.contactDisplayName,
    contactPhoneNormalized: c.contactPhoneNormalized,
    lastMessagePreview: c.lastMessagePreview,
    lastMessageDirection: c.lastMessageDirection,
    lastMessageAtUtc: c.lastMessageAtUtc ? new Date(c.lastMessageAtUtc).toISOString() : null,
    status: c.status,
    isArchived: Boolean(c.isArchived),
    isPinned: Boolean(c.isPinned),
    aiMode: c.aiMode ?? "AUTO",
    aiPauseReason: c.aiPauseReason ?? null,
    hasOpenEscalation: Boolean(c.hasOpenEscalation),
    followUpPhase: c.followUpPhase ?? null,
    awaitingHumanReply: Boolean(c.awaitingHumanReply),
    aiReplyHealth: c.aiReplyHealth ?? null,
    unread: Boolean(c.unread),
  }));
}

function ActionIcon({
  name, title, onClick, disabled, active = false,
}: {
  name: GlyphName; title: string; onClick: () => void; disabled?: boolean; active?: boolean;
}) {
  return (
    <button
      type="button" onClick={onClick} disabled={disabled} title={title}
      aria-label={title} aria-pressed={name === "info" ? active : undefined}
      className={
        "grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-40 " +
        (active ? "bg-primary/15 text-primary"
          : "text-muted-foreground hover:bg-surface hover:text-foreground")
      }
    >
      <Glyph name={name} />
    </button>
  );
}

function Avatar({ c, size = "md" }: { c: ConversationRow; size?: "sm" | "md" | "lg" }) {
  const shape = size === "lg" ? "h-[76px] w-[76px] text-[30px]"
    : size === "sm" ? "h-10 w-10 text-base" : "h-11 w-11 text-base";
  return <div aria-hidden="true" className={
    "grid shrink-0 place-items-center rounded-full font-bold ring-1 ring-border/70 select-none " +
    shape + " " + avatarTone(c.conversationId)
  }>{contactInitial(c) ?? <Glyph name="user" size={size === "lg" ? 32 : 20} />}</div>;
}

export function InboxPanel({
  initialConversations,
  initialCounts,
  initialHasMore,
  initialCursor,
  initialSelectedId,
  requestedConversationUnavailable = false,
  initialFilter = "ALL",
  canResumeAll = false,
  canManagePrivacy = false,
  initialResetRevision = null,
}: {
  initialConversations: ConversationRow[];
  canResumeAll?: boolean;
  canManagePrivacy?: boolean;
  initialResetRevision?: string|null;
  initialCounts: Counts;
  initialHasMore: boolean;
  initialCursor: ConversationCursor | null;
  initialSelectedId?: string | null;
  requestedConversationUnavailable?: boolean;
  initialFilter?: InboxFilter;
}) {
  const [conversations, setConversations] = useState(initialConversations);
  const [privacySelection, setPrivacySelection] = useState<string[] | null>(null);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [counts, setCounts] = useState(initialCounts);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [cursor, setCursor] = useState<ConversationCursor | null>(initialCursor);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [browsingOlder, setBrowsingOlder] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  // A deep-linked conversation must be selected on the very first render.
  // Otherwise a cancelled mount-time timer can leave a valid URL on an empty pane.
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    initialConversations.some(c => c.conversationId === initialSelectedId)
      ? (initialSelectedId ?? null) : null,
  );
  const [selectedSnapshot, setSelectedSnapshot] = useState<ConversationRow | null>(() =>
    initialConversations.find(c => c.conversationId === initialSelectedId) ?? null,
  );
  const [mobileThread, setMobileThread] = useState(() =>
    initialConversations.some(c => c.conversationId === initialSelectedId),
  );
  const { setThreadOpen } = useInboxChrome();
  useEffect(() => {
    setThreadOpen(mobileThread);
    return () => setThreadOpen(false);
  }, [mobileThread, setThreadOpen]);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [olderCursor, setOlderCursor] = useState<MessageCursor | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [escalation, setEscalation] = useState<{
    id: string; status: "OPEN" | "ACKNOWLEDGED"; phase: "NEEDS_ATTENTION" | "IN_PROGRESS" | "WAITING_CUSTOMER";
    reason: string; reasonCode: string; notificationStatus: string; notificationError?: string | null;
    lastHumanReplyAtUtc?: string | null;
  } | null>(null);
  const [followUpEvents, setFollowUpEvents] = useState<Array<{type: string; at: string}>>([]);
  const [escalating, setEscalating] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [whatsappSendReady, setWhatsappSendReady] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    const probe = async () => {
      try {
        const response = await fetch("/api/channels/whatsapp/status", { cache: "no-store" });
        if (!response.ok) throw new Error("Unable to check WhatsApp");
        const state = await response.json() as { uiState?: string };
        if (active) setWhatsappSendReady(state.uiState === "READY");
      } catch {
        // A failed live probe must never leave manual sending enabled.
        if (active) setWhatsappSendReady(false);
      }
    };
    void probe();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void probe();
    }, 20_000);
    window.addEventListener("focus", probe);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", probe);
    };
  }, []);

  const [resuming, setResuming] = useState(false);
  const [resumingAll, setResumingAll] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);
  const [checkingAi, setCheckingAi] = useState(false);
  const [trackedReply, setTrackedReply] = useState<{ conversationId: string; jobId: string; startedAt: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const selectedIdRef = useRef<string | null>(initialSelectedId ?? null);
  const initialDeepLinkOpened = useRef<string | null>(null);
  const mobileThreadRef = useRef(false);
  const readWatermarksRef = useRef<Map<string, string>>(new Map());
  const listRequestRef = useRef(0);
  const resetRevisionRef = useRef<string|null|undefined>(initialResetRevision);
  const listBusyRef = useRef(false);
  const browsingOlderRef = useRef(false);
  const listScroller = useRef<HTMLDivElement | null>(null);
  const listSentinel = useRef<HTMLDivElement | null>(null);
  const messageScroller = useRef<HTMLDivElement | null>(null);
  const textArea = useRef<HTMLTextAreaElement | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const shouldStickBottom = useRef(true);
  const previousMessageKey = useRef("");
  const restoringOlder = useRef<{ height: number; top: number } | null>(null);

  const selected = selectedSnapshot?.conversationId === selectedId ? selectedSnapshot : conversations.find(c => c.conversationId === selectedId) ?? null;
  const draft = selectedId ? drafts[selectedId] ?? "" : "";
  const status = selected ? conversationStatus(selected) : null;

  const setDraft = useCallback((value: string) => {
    const id = selectedIdRef.current;
    if (!id) return;
    setDrafts(prev => ({ ...prev, [id]: value }));
  }, []);

  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);
  useEffect(() => { mobileThreadRef.current = mobileThread; }, [mobileThread]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchText.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const loadFirstPage = useCallback(async (silent = false) => {
    const requestId = ++listRequestRef.current;
    const requestedSelectedId = selectedIdRef.current;
    const workQueue = filter === "REVIEW" || filter === "FOLLOW_UP";
    if (!silent) setLoadingList(true);
    try {
      const params = new URLSearchParams({
        limit: String(LIST_PAGE_SIZE), filter, search: debouncedSearch,
      });
      if (requestedSelectedId) params.set("selectedId", requestedSelectedId);
      const response = await fetch("/api/inbox/conversations?" + params.toString(), {
        credentials: "same-origin", cache: "no-store",
      });
      const data = await response.json() as {
        conversations?: Array<ConversationRow & { lastMessageAtUtc: Date | string | null }>;
        counts?: Counts;
        resetRevision?: string|null;
        selectedConversation?: ConversationRow | null;
        hasMore?: boolean;
        nextCursor?: ConversationCursor | null;
        error?: string;
      };
      if (!response.ok) throw new Error(mapUserFacingError(data, "تعذر تحديث الشاتات"));
      if (requestId !== listRequestRef.current) return;
      const latest = serializeConversations(data.conversations ?? []);
      if(data.resetRevision!==undefined && data.resetRevision!==resetRevisionRef.current && (resetRevisionRef.current!==undefined || data.resetRevision!==null)){
        browsingOlderRef.current=false;setBrowsingOlder(false);resetRevisionRef.current=data.resetRevision;setConversations(latest);selectedIdRef.current=null;setSelectedId(null);setSelectedSnapshot(null);setMessages([]);setDrafts({});setDetailsOpen(false);setMobileThread(false);setPrivacySelection(null);setCounts(data.counts??{total:0,unread:0});setCursor(data.nextCursor??null);setHasMore(Boolean(data.hasMore));return;
      }
      if(data.resetRevision!==undefined)resetRevisionRef.current=data.resetRevision;
      setConversations(prev => {
        if (workQueue) return latest;
        if (!silent) {
          // Preserve the selected deep-link target even when it predates the
          // most recent page or is archived and absent from the active filter.
          const wanted = selectedIdRef.current ?? initialSelectedId;
          const selectedRow = wanted ? prev.find(c => c.conversationId === wanted) : null;
          return selectedRow && !latest.some(c => c.conversationId === wanted)
            ? [selectedRow, ...latest] : latest;
        }
        const byId = new Map<string, ConversationRow>();
        for (const row of prev) byId.set(row.conversationId, row);
        for (const row of latest) byId.set(row.conversationId, row);
        return sortRows([...byId.values()]);
      });
      if (requestedSelectedId && requestedSelectedId === selectedIdRef.current && data.selectedConversation === null) setConversations(prev=>prev.filter(c=>c.conversationId!==requestedSelectedId));
      if (data.counts) setCounts(data.counts);
      const updatedSelection = latest.find(c => c.conversationId === selectedIdRef.current);
      if (updatedSelection) setSelectedSnapshot(updatedSelection);
      else if (requestedSelectedId && requestedSelectedId === selectedIdRef.current && data.selectedConversation) {
        setSelectedSnapshot(serializeConversations([data.selectedConversation])[0] ?? null);
      } else if (requestedSelectedId && requestedSelectedId === selectedIdRef.current && data.selectedConversation === null) {
        setSelectedSnapshot(null); selectedIdRef.current=null; setSelectedId(null); setMessages([]); setMobileThread(false); setDetailsOpen(false);
      }
      if (!silent || workQueue) {
        browsingOlderRef.current=false; setBrowsingOlder(false);
        setCursor(data.nextCursor ?? null);
        setHasMore(Boolean(data.hasMore));
      }
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "تعذر تحميل المحادثات");
    } finally {
      if (requestId === listRequestRef.current) setLoadingList(false);
    }
  }, [filter, debouncedSearch, initialSelectedId]);

  const refreshListRef = useRef(loadFirstPage);
  useEffect(() => { refreshListRef.current=loadFirstPage; }, [loadFirstPage]);
  const refreshAfterAction = useCallback(() => refreshListRef.current(false), []);

  const loadNextPage = useCallback(async () => {
    if (!hasMore || !cursor || loadingMore || loadingList || listBusyRef.current) return;
    listBusyRef.current = true;
    setLoadingMore(true);
    const requestId = listRequestRef.current;
    try {
      const params = new URLSearchParams({
        limit: String(LIST_PAGE_SIZE), filter, search: debouncedSearch,
        beforeAt: cursor.beforeAt, beforeId: cursor.beforeId,
      });
      const response = await fetch("/api/inbox/conversations?" + params.toString(), {
        credentials: "same-origin", cache: "no-store",
      });
      const data = await response.json() as {
        conversations?: ConversationRow[];
        nextCursor?: ConversationCursor | null;
        hasMore?: boolean;
        counts?: Counts;
        error?: string;
      };
      if (!response.ok) throw new Error(mapUserFacingError(data, "تعذر تحميل محادثات أكثر"));
      if (requestId !== listRequestRef.current) return;
      const next = serializeConversations(data.conversations ?? []);
      if (filter === "REVIEW" || filter === "FOLLOW_UP") { browsingOlderRef.current=true; setBrowsingOlder(true); }
      setConversations(prev => {
        const known = new Set(prev.map(c => c.conversationId));
        return sortRows([...prev, ...next.filter(c => !known.has(c.conversationId))]);
      });
      setHasMore(Boolean(data.hasMore));
      setCursor(data.nextCursor ?? null);
      if (data.counts) setCounts(data.counts);
      const updatedSelection = next.find(c => c.conversationId === selectedIdRef.current);
      if (updatedSelection) setSelectedSnapshot(updatedSelection);
    } catch (err) {
      if (requestId === listRequestRef.current) {
        setError(err instanceof Error ? err.message : "تعذر تحميل محادثات أكثر");
      }
    } finally {
      listBusyRef.current = false;
      setLoadingMore(false);
    }
  }, [hasMore, cursor, loadingMore, loadingList, filter, debouncedSearch]);

  useEffect(() => {
    if (
      filter === initialFilter
      && debouncedSearch === ""
      && listRequestRef.current === 0
    ) {
      // Initial server-rendered page is ready; avoid a duplicate request.
      listRequestRef.current = 1;
      return;
    }
    listRequestRef.current += 1;
    setCursor(null);
    setHasMore(false);
    browsingOlderRef.current=false; setBrowsingOlder(false);
    setConversations([]);
    listScroller.current?.scrollTo({ top: 0 });
    void loadFirstPage();
  }, [filter, debouncedSearch, loadFirstPage, initialFilter]);

  useEffect(() => {
    const root = listScroller.current;
    const target = listSentinel.current;
    if (!root || !target || !hasMore || loadingMore || loadingList) return;
    const observer = new IntersectionObserver(
      entries => { if (entries.some(e => e.isIntersecting)) void loadNextPage(); },
      { root, rootMargin: "240px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [loadNextPage, hasMore, loadingMore, loadingList, conversations.length]);

  const acknowledgeRead = useCallback(async (id: string, visible: MessageRow[]) => {
    const received = visible.filter(m => m.direction === "INBOUND")
      .map(m => m.receivedAtUtc)
      .filter(Boolean)
      .sort();
    const upTo = received.at(-1);
    if (!upTo || document.hidden || readWatermarksRef.current.get(id) === upTo) return;
    if (window.matchMedia("(max-width: 767px)").matches && !mobileThreadRef.current) return;
    try {
      const res = await fetch(
        "/api/inbox/conversations/" + encodeURIComponent(id) + "/read",
        { method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ upTo: new Date(upTo).toISOString() }) },
      );
      if (res.ok && selectedIdRef.current === id) {
        readWatermarksRef.current.set(id, upTo);
        setConversations(prev => prev.map(c => c.conversationId === id ? { ...c, unread: false } : c));
        setSelectedSnapshot(prev => prev?.conversationId === id ? { ...prev, unread: false } : prev);
        // Exact server counts refresh on next list poll.
      }
    } catch {
      // Read receipts must not block message rendering.
    }
  }, []);

  const loadMessages = useCallback(async (id: string, silent = false) => {
    if (!silent) setLoadingThread(true);
    try {
      const response = await fetch(
        "/api/inbox/conversations/" + encodeURIComponent(id) +
          "/messages?limit=" + MESSAGE_PAGE_SIZE,
        { credentials: "same-origin", cache: "no-store" },
      );
      const data = await response.json() as { messages?: MessageRow[]; error?: string };
      if (response.status === 404 && selectedIdRef.current === id) {
        setConversations(prev => prev.filter(c => c.conversationId !== id));
        selectedIdRef.current = null;
        setSelectedId(null); setSelectedSnapshot(null); setMessages([]);
        setDetailsOpen(false); setMobileThread(false); setLoadingThread(false);
        return;
      }
      if (!response.ok) throw new Error(mapUserFacingError(data, "تعذر تحميل الرسائل"));
      if (selectedIdRef.current !== id) return;
      const next = data.messages ?? [];
      if (silent) {
        setMessages(prev => {
          const byId = new Map(prev.map(m => [m.messageId, m]));
          for (const item of next) {
            const previous=byId.get(item.messageId);
            byId.set(item.messageId, previous?.deliveryEvidence==="DELIVERED" ? {...item,deliveryEvidence:"DELIVERED"} : item);
          }
          return [...byId.values()].sort((a,b) => {
            const ta = new Date(a.providerTimestampUtc || a.createdAtUtc).getTime();
            const tb = new Date(b.providerTimestampUtc || b.createdAtUtc).getTime();
            return ta - tb || a.messageId.localeCompare(b.messageId);
          });
        });
      } else {
        shouldStickBottom.current = true;
        setMessages(next);
        setHasOlder(next.length === MESSAGE_PAGE_SIZE);
        const first = next[0];
        setOlderCursor(first ? {
          beforeAt: first.providerTimestampUtc || first.createdAtUtc,
          beforeCreatedAt: first.createdAtUtc,
          beforeMessageId: first.messageId,
        } : null);
      }
      void acknowledgeRead(id, next);
    } catch (err) {
      if (!silent && selectedIdRef.current === id) {
        setMessages([]);
        setError(err instanceof Error ? err.message : "تعذر تحميل الرسائل");
      }
    } finally {
      if (!silent && selectedIdRef.current === id) setLoadingThread(false);
    }
  }, [acknowledgeRead]);

  const selectConversation = useCallback((id: string) => {
    selectedIdRef.current = id;
    setSelectedId(id);
    setSelectedSnapshot(conversations.find(c => c.conversationId === id) ?? null);
    mobileThreadRef.current = true;
    setMobileThread(true);
    setDetailsOpen(false);
    setEscalation(null);
    setFollowUpEvents([]);
    setNotice(null);
    setTrackedReply(null);
    setError(null);
    setMessages([]);
    setHasOlder(false);
    setOlderCursor(null);
    shouldStickBottom.current = true;
    void loadMessages(id);
  }, [loadMessages, conversations]);

  const fetchEscalation = useCallback(async (id: string) => {
    try {
      const res = await fetch("/api/inbox/conversations/" + encodeURIComponent(id) + "/escalation",
        { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json() as { escalation?: typeof escalation; events?: Array<{type: string; at: string}> };
      if (selectedIdRef.current === id) {
        setEscalation(data.escalation ?? null);
        setFollowUpEvents(data.events ?? []);
      }
    } catch { /* Noncritical: chat still works. */ }
  }, []);

  useEffect(() => {
    const id = selectedIdRef.current;
    if (id) void fetchEscalation(id);
    const timer = window.setInterval(() => {
      const currentId = selectedIdRef.current;
      if (currentId && !document.hidden) void fetchEscalation(currentId);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [selectedId, fetchEscalation]);

  useEffect(() => {
    if (!initialSelectedId || initialDeepLinkOpened.current === initialSelectedId) return;
    if (!conversations.some(c => c.conversationId === initialSelectedId)) return;
    // Crucially, mark the link as handled AFTER the timer actually executes.
    // React can cancel a scheduled effect due to a list update or StrictMode;
    // marking beforehand made the original bug unrecoverable.
    const timer = window.setTimeout(() => {
      if (initialDeepLinkOpened.current === initialSelectedId) return;
      initialDeepLinkOpened.current = initialSelectedId;
      selectConversation(initialSelectedId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialSelectedId, conversations, selectConversation]);

  const escalateConversation = useCallback(async () => {
    const id = selectedIdRef.current;
    if (!id || escalating) return;
    const reason = window.prompt("سبب التدخل البشري المطلوب (مثال: العميل طلب مدير أو مساعدة خاصة):");
    if (!reason?.trim()) return;
    setEscalating(true);
    try {
      const res = await fetch("/api/inbox/conversations/" + encodeURIComponent(id) + "/escalation", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const data = await res.json() as { escalation?: typeof escalation; error?: string; created?: boolean };
      if (!res.ok) throw new Error(mapUserFacingError(data, "تعذر تصعيد المحادثة"));
      if (selectedIdRef.current === id) {
        setEscalation(data.escalation ?? null);
        setNotice(data.created
          ? data.escalation?.notificationStatus === "PENDING"
            ? "اتفتحت حالة تدخل بشري واتجدول إشعار واتساب للمالك."
            : "اتفتحت حالة تدخل بشري، لكن إشعارات المالك مش مفعلة أو الرقم مش مؤكد."
          : "المحادثة لها بالفعل حالة تدخل بشري مفتوحة؛ مش هيتبعت تنبيه مكرر.");
        setConversations(prev => prev.map(row => row.conversationId === id
          ? { ...row, hasOpenEscalation: true, followUpPhase: "NEEDS_ATTENTION", aiMode: "HUMAN_PAUSED", aiPauseReason: "ESCALATION" } : row));
        setSelectedSnapshot(prev => prev?.conversationId === id
          ? { ...prev, hasOpenEscalation: true, aiMode: "HUMAN_PAUSED", aiPauseReason: "ESCALATION" } : prev);
        if (data.created) setCounts(prev => ({ ...prev, followUp: (prev.followUp ?? 0) + 1 }));
      }
      void refreshAfterAction();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تصعيد المحادثة");
    } finally { setEscalating(false); }
  }, [escalating, refreshAfterAction]);

  const updateEscalation = useCallback(async (status: "ACKNOWLEDGED" | "RESOLVED") => {
    const id = selectedIdRef.current;
    if (!id) return;
    if (status === "RESOLVED" && !window.confirm("هل اتأكدت إن مشكلة العميل اتحلت فعلًا؟\nالإغلاق اليدوي بيوقف المتابعة، ومش هيعتبر مجرد الرد على العميل دليل على الحل.")) return;
    setEscalating(true);
    try {
      const res = await fetch("/api/inbox/conversations/" + encodeURIComponent(id) + "/escalation", {
        method: "PATCH", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json() as { escalation?: typeof escalation; error?: string };
      if (!res.ok) throw new Error(mapUserFacingError(data, "تعذر تحديث التصعيد"));
      if (selectedIdRef.current === id) {
        setEscalation(data.escalation ?? null);
        void fetchEscalation(id);
        if (status === "RESOLVED") {
          setConversations(prev => prev.map(row => row.conversationId === id
            ? { ...row, hasOpenEscalation: false, followUpPhase: null } : row));
          setSelectedSnapshot(prev => prev?.conversationId === id
            ? { ...prev, hasOpenEscalation: false, followUpPhase: null } : prev);
          // The follow-up filter must immediately stop listing a resolved case.
          // Refresh both the queue and the selected conversation after the action.
          setCounts(prev => ({ ...prev, followUp: Math.max(0, (prev.followUp ?? 0) - 1) }));
        }
        setNotice(status === "RESOLVED"
          ? "تم إغلاق حالة التدخل. تقدر ترجع البوت من أعلى المحادثة لما تكون جاهز."
          : "تم تأكيد استلام الحالة. صاحب البيزنس يعرف إنها قيد المتابعة.");
      }
      void refreshAfterAction();
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر تحديث التصعيد"); }
    finally { setEscalating(false); }
  }, [refreshAfterAction, fetchEscalation]);

  const loadOlder = useCallback(async () => {
    const id = selectedIdRef.current;
    if (!id || !olderCursor || !hasOlder || loadingOlder) return;
    setLoadingOlder(true);
    const scroller = messageScroller.current;
    if (scroller) restoringOlder.current = { height: scroller.scrollHeight, top: scroller.scrollTop };
    try {
      const params = new URLSearchParams({
        limit: String(MESSAGE_PAGE_SIZE),
        beforeAt: olderCursor.beforeAt,
        beforeCreatedAt: olderCursor.beforeCreatedAt,
        beforeMessageId: olderCursor.beforeMessageId,
      });
      const res = await fetch(
        "/api/inbox/conversations/" + encodeURIComponent(id) + "/messages?" + params.toString(),
        { credentials: "same-origin", cache: "no-store" },
      );
      const data = await res.json() as { messages?: MessageRow[]; error?: string };
      if (!res.ok) throw new Error(mapUserFacingError(data, "تعذر تحميل الرسائل الأقدم"));
      if (selectedIdRef.current !== id) return;
      const older = data.messages ?? [];
      setMessages(prev => {
        const known = new Set(prev.map(m => m.messageId));
        return [...older.filter(m => !known.has(m.messageId)), ...prev];
      });
      setHasOlder(older.length === MESSAGE_PAGE_SIZE);
      const first = older[0];
      setOlderCursor(first ? {
        beforeAt: first.providerTimestampUtc || first.createdAtUtc,
        beforeCreatedAt: first.createdAtUtc,
        beforeMessageId: first.messageId,
      } : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تحميل الرسائل");
    } finally { setLoadingOlder(false); }
  }, [olderCursor, hasOlder, loadingOlder]);

  useEffect(() => {
    const scroller = messageScroller.current;
    if (!scroller) return;
    if (restoringOlder.current) {
      const before = restoringOlder.current;
      scroller.scrollTop = before.top + scroller.scrollHeight - before.height;
      restoringOlder.current = null;
      return;
    }
    const latestKey = messages.at(-1)?.messageId ?? "";
    if (latestKey && latestKey !== previousMessageKey.current && shouldStickBottom.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    previousMessageKey.current = latestKey;
  }, [messages, selectedId]);

  const scrollToBottom = useCallback(() => {
    const el = messageScroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    shouldStickBottom.current = true;
    setShowScrollDown(false);
  }, []);

  useEffect(() => {
    const tick = () => {
      if (document.hidden || listBusyRef.current || browsingOlderRef.current) return;
      void loadFirstPage(true);
    };
    const interval = window.setInterval(tick, LIST_POLL_MS);
    return () => window.clearInterval(interval);
  }, [loadFirstPage]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      const id = selectedIdRef.current;
      if (id) void loadMessages(id, true);
    }, THREAD_POLL_MS);
    return () => window.clearInterval(interval);
  }, [loadMessages]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (e.key === "Escape") {
        setDetailsOpen(false);
        if (mobileThread) setMobileThread(false);
        return;
      }
      if (
        (e.key === "/" || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)))
        && !target?.matches("input,textarea,[contenteditable=true]")
      ) {
        e.preventDefault();
        searchInput.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileThread]);

  const updateChatMetadata = useCallback(async (field: "archived" | "pinned", value: boolean) => {
    const id = selectedIdRef.current;
    if (!id) return;
    try {
      const result = await fetch("/api/inbox/conversations/" + encodeURIComponent(id) + "/metadata", {
        method: "PATCH", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      });
      if (!result.ok) {
        const response = await result.json() as { code?: string; error?: string };
        throw new Error(mapUserFacingError(response, "تعذر تحديث المحادثة"));
      }
      const fieldName = field === "archived" ? "isArchived" : "isPinned";
      setConversations(prev => prev.map(row => row.conversationId === id ? { ...row, [fieldName]: value } : row));
      setSelectedSnapshot(prev => prev?.conversationId === id ? { ...prev, [fieldName]: value } : prev);
      setNotice(field === "archived" ? value ? "المحادثة اتحفظت في الأرشيف." : "المحادثة رجعت للقائمة."
        : value ? "تم تثبيت المحادثة." : "تم إلغاء التثبيت.");
      void loadFirstPage(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "تعذر تحديث المحادثة");
    }
  }, [loadFirstPage]);

  const changePrivacy = useCallback(async (action: "remove" | "private" | "approve", ids: string[]) => {
    if (!ids.length || privacyBusy) return;
    const prompt = action === "remove" ? "إزالة المحادثات من درڤو ومنع ظهور رسائل هذه الأرقام مستقبلًا. السجل المخزن لا يُمحى نهائيًا ولا تتأثر محادثات واتساب. هل تريد المتابعة؟"
      : action === "private" ? "استثناء هذا الرقم وإخفاء محادثاته من الصندوق. يمكن إلغاء الاستثناء من الإعدادات." : "اعتماد الرقم للسماح بالموظف الذكي حسب وضع التشغيل الحالي؟";
    if (!window.confirm(prompt)) return;
    setPrivacyBusy(true);
    try {
      const response = await fetch("/api/inbox/conversations/privacy", {method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body: JSON.stringify(action === "remove" ? {action,conversationIds:ids} : {action,conversationId:ids[0]})});
      const data = await response.json();
      if(!response.ok) throw new Error(mapUserFacingError(data,"تعذر حفظ الخصوصية"));
      if(action !== "approve"){
        const removed = new Set<string>((data.removedIds ?? ids).map((id:string)=>id.toLowerCase()));
        const privatePhone = action === "private" ? conversations.find(c=>c.conversationId===ids[0])?.contactPhoneNormalized : null;
        const shouldHide = (c:ConversationRow) => removed.has(c.conversationId.toLowerCase()) || Boolean(privatePhone && c.contactPhoneNormalized===privatePhone);
        ++listRequestRef.current;
        setConversations(prev=>prev.filter(c=>!shouldHide(c)));
        setSelectedSnapshot(null); selectedIdRef.current=null; setSelectedId(null); setMessages([]);
        setMobileThread(false);setDetailsOpen(false);setPrivacySelection(null);
      }
      setNotice(action==="approve"?"تم اعتماد الرقم.":"تم تطبيق الخصوصية.");
      void loadFirstPage(false);
    } catch(e){setError(e instanceof Error?e.message:"تعذر حفظ الخصوصية");}
    finally{setPrivacyBusy(false);}
  }, [privacyBusy, conversations, loadFirstPage]);

  const sendManual = useCallback(async () => {
    const id = selectedIdRef.current;
    const text = (id ? drafts[id] ?? "" : "").trim();
    if (!id || !text || sending) return;
    if (whatsappSendReady !== true) {
      setError("الإرسال متوقف لحد ما اتصال واتساب يتأكد. الرسالة لسه محفوظة في المسودة.");
      return;
    }
    setSending(true);
    setError(null);
    const idempotencyKey = crypto.randomUUID();
    try {
      const res = await fetch(
        "/api/inbox/conversations/" + encodeURIComponent(id) + "/messages",
        {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, idempotencyKey }),
        },
      );
      const data = await res.json() as { status?: string; error?: string; code?: string };
      if (data.status === "AMBIGUOUS") {
        throw new Error("نتيجة إرسال الرسالة غير مؤكدة. راجع المحادثة قبل ما تعيد المحاولة.");
      }
      if (!res.ok) throw new Error(mapUserFacingError(data, "تعذر إرسال الرسالة"));
      setDrafts(prev => ({ ...prev, [id]: "" }));
      if (textArea.current) textArea.current.style.height = "auto";
      const newManualState = {
        aiMode: "HUMAN_PAUSED" as const,
        aiPauseReason: "HUMAN_TAKEOVER",
        aiReplyHealth: null,
        lastMessagePreview: text,
        lastMessageDirection: "OUTBOUND" as const,
        lastMessageAtUtc: new Date().toISOString(),
      };
      setSelectedSnapshot(prev => prev?.conversationId === id ? { ...prev, ...newManualState } : prev);
      setConversations(prev => sortRows(prev.map(c => c.conversationId !== id ? c : {
        ...c,
        aiMode: "HUMAN_PAUSED" as const,
        aiPauseReason: "HUMAN_TAKEOVER",
        aiReplyHealth: null,
        lastMessagePreview: text,
        lastMessageDirection: "OUTBOUND" as const,
        lastMessageAtUtc: new Date().toISOString(),
      })));
      await loadMessages(id, true);
      void refreshAfterAction();
      shouldStickBottom.current = true;
      scrollToBottom();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إرسال الرسالة");
    } finally {
      setSending(false);
    }
  }, [drafts, sending, whatsappSendReady, loadMessages, scrollToBottom, refreshAfterAction]);

  const resumeAi = useCallback(async () => {
    const id = selectedIdRef.current;
    if (!id || resuming) return;
    const c = conversations.find(item => item.conversationId === id);
    if (c?.aiMode === "SAFETY_PAUSED" &&
      !window.confirm("راجع الرسائل واتأكد إن مفيش رد مكرر قبل تشغيل الموظف الذكي.")) return;
    setResuming(true);
    setError(null);
    try {
      const res = await fetch(
        "/api/inbox/conversations/" + encodeURIComponent(id) + "/ai/resume",
        { method: "POST", credentials: "same-origin" },
      );
      const data = await res.json() as {
        state?: { mode: ConversationAiMode; pauseReason: string | null };
        catchUp?: { scheduled: boolean; pendingCount: number; jobId?: string; reason?: string };
        error?: string;
      };
      if (!res.ok) throw new Error(mapUserFacingError(data, "تعذر إرجاع الرد التلقائي"));
      setSelectedSnapshot(prev => prev?.conversationId === id
        ? { ...prev, aiMode: data.state?.mode ?? "AUTO", aiPauseReason: data.state?.pauseReason ?? null }
        : prev);
      setConversations(prev => prev.map(item => item.conversationId !== id ? item : {
        ...item, aiMode: data.state?.mode ?? "AUTO",
        aiPauseReason: data.state?.pauseReason ?? null,
      }));
      const result = data.catchUp;
      if (result?.scheduled && result.jobId) {
        setTrackedReply({ conversationId: id, jobId: result.jobId, startedAt: Date.now() });
      }
      setNotice(result?.scheduled
        ? "البوت استلم المحادثة. رد " + result.pendingCount + " رسالة اتجدول، ولسه بنتأكد من الإرسال."
        : result?.reason === "AI_DISABLED"
          ? "تم تسليم المحادثة، لكن الرد الآلي مقفول من إعدادات الرقم."
          : result?.reason === "REPLY_IN_FLIGHT"
            ? "فيه رد بيتبعت بالفعل. استنى وشوف المحادثة قبل أي إجراء."
            : result?.reason === "STALE_INBOUND"
              ? "البوت رجع. الرسالة السابقة قديمة ومش هيرد عليها تلقائيًا."
              : "الرد الآلي رجع للمحادثة. مفيش رد جديد اتجدول.");
      void refreshAfterAction();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تشغيل الموظف الذكي");
    } finally { setResuming(false); }
  }, [conversations, resuming, refreshAfterAction]);

  const resumeAllAi = useCallback(async () => {
    if (resumingAll || !canResumeAll) return;
    if (!window.confirm(
      "ترجع كل المحادثات المستلمة بواسطة الفريق للبوت؟\\n" +
      "الرد التلقائي هيشتغل على الرسائل الجديدة فقط، ومش هيعيد الرد على الرسائل القديمة.\\n" +
      "المحادثات المتصعدة لتدخل بشري أو المتوقفة لأسباب أمان مش هتتغيّر.",
    )) return;
    setResumingAll(true);
    setBulkFeedback(null);
    setError(null);
    try {
      const response = await fetch("/api/inbox/conversations/ai/resume-all", {
        method: "POST", credentials: "same-origin",
      });
      const data = await response.json() as { resumed?: number; error?: string };
      if (!response.ok) throw new Error(mapUserFacingError(data, "تعذر إرجاع المحادثات للبوت"));
      const total = data.resumed ?? 0;
      setBulkFeedback(total > 0
        ? "تم إرجاع " + total.toLocaleString("ar-EG-u-nu-latn") + " محادثة للبوت. هيرد على الرسائل الجديدة فقط."
        : "مفيش محادثات متاحة للإرجاع. حالات التدخل البشري المفتوحة وإيقاف الأمان مستثناة.");
      await loadFirstPage();
    } catch (err) {
      setBulkFeedback(err instanceof Error ? err.message : "تعذر إرجاع المحادثات");
    } finally {
      setResumingAll(false);
    }
  }, [canResumeAll, resumingAll, loadFirstPage]);

  const checkAiDelivery = useCallback(async (id: string, jobId?: string) => {
    const params = new URLSearchParams({ includeJob: "1" });
    if (jobId) params.set("jobId", jobId);
    const response = await fetch(
      "/api/inbox/conversations/" + encodeURIComponent(id) + "/ai?" + params.toString(),
      { credentials: "same-origin", cache: "no-store" },
    );
    const data = await response.json() as { job?: InboxJobResult | null; error?: string };
    if (!response.ok) throw new Error(mapUserFacingError(data, "تعذر متابعة حالة الرد"));
    if (selectedIdRef.current !== id) return null;
    setNotice(aiDeliveryNotice(data.job ?? null));
    if (data.job?.status === "SENT") { void loadMessages(id, true); void refreshAfterAction(); }
    return data.job ?? null;
  }, [loadMessages, refreshAfterAction]);

  useEffect(() => {
    if (!trackedReply) return;
    let closed = false;
    let busy = false;
    const { conversationId, jobId, startedAt } = trackedReply;
    const poll = async () => {
      if (closed || busy || document.hidden || selectedIdRef.current !== conversationId) return;
      busy = true;
      try {
        const result = await checkAiDelivery(conversationId, jobId);
        if (closed) return;
        if (result && !["PENDING", "PROCESSING"].includes(result.status)) {
          setTrackedReply(prev => prev?.jobId === jobId ? null : prev);
        } else if (Date.now() - startedAt > 150_000) {
          setTrackedReply(prev => prev?.jobId === jobId ? null : prev);
        }
      } catch {
        if (!closed && selectedIdRef.current === conversationId) {
          setNotice("تعذر التأكد من إرسال الرد. راجع حالة مهمة الرد الذكي قبل ما تحاول تبعت تاني.");
        }
      } finally { busy = false; }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 3500);
    return () => { closed = true; window.clearInterval(interval); };
  }, [trackedReply, checkAiDelivery]);

  const checkLastAiDelivery = useCallback(async () => {
    const id = selectedIdRef.current;
    if (!id || checkingAi) return;
    setCheckingAi(true);
    try {
      await checkAiDelivery(id);
    } catch (error) {
      if (selectedIdRef.current === id) {
        setNotice(error instanceof Error ? error.message : "تعذر متابعة حالة الموظف الذكي");
      }
    } finally { setCheckingAi(false); }
  }, [checkAiDelivery, checkingAi]);

  const actionFilters: Array<{ id: InboxFilter; label: string; count?: number }> = [
    { id: "ALL", label: "النشطة", count: counts.total },
    { id: "UNREAD", label: "غير مقروء", count: counts.unread },
    { id: "REVIEW", label: "بحاجة لمراجعتك", count: counts.review },
    { id: "FOLLOW_UP", label: "متابعة الفريق", count: counts.followUp },
    { id: "HUMAN", label: "مع الفريق/موقوف" },
    { id: "AUTO", label: "وضع الرد الآلي" },
    { id: "PINNED", label: "المثبتة" },
    { id: "ARCHIVED", label: "المؤرشفة" },
  ];

  const grouped = useMemo(() => sortRows(conversations), [conversations]);
  const loadedCount = grouped.length;
  const failedCount = grouped.filter(c => conversationStatus(c).attention).length;
  const reviewCount = counts.review ?? failedCount;
  const selecting = privacySelection !== null;
  const toggleSelection = (row: ConversationRow) => {
    if (!row.contactPhoneNormalized || privacyBusy) return;
    setPrivacySelection(prev => prev === null ? null : prev.includes(row.conversationId) ? prev.filter(id => id !== row.conversationId) : prev.length < 25 ? [...prev, row.conversationId] : prev);
  };

  return (
    <div dir="rtl" className="relative flex h-full min-h-0 min-w-0 w-full isolate overflow-hidden overscroll-none bg-background font-sans text-foreground"
      style={{ backgroundImage: "radial-gradient(720px 420px at 85% -10%, color-mix(in srgb, var(--primary) 13%, transparent), transparent 65%), radial-gradient(560px 380px at 0% 110%, color-mix(in srgb, var(--primary) 7%, transparent), transparent 60%), linear-gradient(180deg, color-mix(in srgb, var(--surface) 45%, var(--background)), var(--background) 42%)" }}>
      <aside className={
        "flex h-full min-h-0 w-full shrink-0 flex-col overflow-hidden border-l border-border/50 bg-background/80 backdrop-blur-xl md:w-[350px] lg:w-[370px] xl:w-[392px] " +
        (mobileThread ? "hidden md:flex" : "flex") +
        (!mobileThread ? " pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0" : "")
      } aria-label="قائمة المحادثات">
        <header className="shrink-0 px-5 pb-2 pt-5">
          <div className="relative -mx-5 -mt-5 mb-4 overflow-hidden px-5 pb-4 pt-5">
            <BrandImage name="employeeAtWork" className="absolute inset-0 h-full w-full opacity-50 [border-radius:0]" imgClassName="object-[center_28%]" />
            <div aria-hidden="true" className="absolute inset-0" style={{ backgroundImage: "linear-gradient(180deg, color-mix(in srgb, var(--background) 18%, transparent), color-mix(in srgb, var(--background) 66%, transparent) 55%, var(--background))" }} />
            <div className="relative">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link href="/dashboard" className="mb-2 inline-flex rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:hidden" aria-label="DRVO AutoRespond">
                    <BrandLogo className="h-6" />
                  </Link>
                  <p className="flex items-center gap-1.5 text-[11px] font-bold text-primary">
                    <span aria-hidden="true" className="drvo-live-dot" />
                    {reviewCount > 0 ? "فيه عملاء مستنيين ردك" : "الموظف الذكي متابع — مفيش حاجة مستنية ردك"}
                  </p>
                  <h1 className="mt-1 font-display text-[34px] font-black leading-10">المحادثات</h1>
                </div>
                <div className="flex items-center gap-0.5 rounded-full border border-border/50 bg-background/55 p-0.5 backdrop-blur">
                  <ActionIcon name="refresh" title="تحديث المحادثات" onClick={() => void loadFirstPage()} disabled={loadingList} />
                  <Link href="/dashboard/agent" className="grid h-10 w-10 place-items-center rounded-xl text-primary transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" title="إعدادات الموظف الذكي"><Glyph name="spark" /></Link>
                </div>
              </div>
              <div className="mt-4 flex items-end gap-6" role="group" aria-label="أرقام المحادثات">
                <button type="button" onClick={() => { setPrivacySelection(null); setFilter("REVIEW"); }} className="text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label="عرض المحادثات بحاجة لمراجعتك">
                  <span className={"block font-display text-[30px] font-black leading-8 tabular-nums " + (reviewCount > 0 ? "text-warning" : "text-foreground")}>{reviewCount.toLocaleString("ar-EG-u-nu-latn")}</span>
                  <span className="mt-0.5 block text-[10px] font-bold text-muted-foreground">بحاجة لمراجعتك</span>
                </button>
                <button type="button" onClick={() => { setPrivacySelection(null); setFilter("UNREAD"); }} className="text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label="عرض المحادثات غير المقروءة">
                  <span className="block font-display text-[30px] font-black leading-8 tabular-nums text-primary">{counts.unread.toLocaleString("ar-EG-u-nu-latn")}</span>
                  <span className="mt-0.5 block text-[10px] font-bold text-muted-foreground">غير مقروء</span>
                </button>
                <button type="button" onClick={() => { setPrivacySelection(null); setFilter("ALL"); }} className="text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label="عرض كل المحادثات النشطة">
                  <span className="block font-display text-[30px] font-black leading-8 tabular-nums">{counts.total.toLocaleString("ar-EG-u-nu-latn")}</span>
                  <span className="mt-0.5 block text-[10px] font-bold text-muted-foreground">محادثة نشطة</span>
                </button>
              </div>
            </div>
          </div>
          {reviewCount > 0 && filter !== "REVIEW" && (
            <div className="drvo-waiting-strip mb-3 flex items-center gap-3 px-4 py-3">
              <span className="font-display text-[34px] font-black leading-none tabular-nums text-warning">{reviewCount.toLocaleString("ar-EG-u-nu-latn")}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-black">عميل مستني ردك</span>
                <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">رد بنفسك، أو رجّع الموظف الذكي يكمل</span>
              </span>
              <button type="button" onClick={() => { setPrivacySelection(null); setFilter("REVIEW"); }} className="min-h-10 shrink-0 rounded-full bg-warning px-4 text-xs font-black text-(--brand-ink) transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">رد عليه</button>
            </div>
          )}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            {canManagePrivacy && <button type="button" aria-pressed={selecting} disabled={privacyBusy} onClick={() => setPrivacySelection(s => s === null ? [] : null)}
              className={"inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-xs font-bold focus-visible:outline-2 focus-visible:outline-ring " + (selecting ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground hover:bg-surface")}>
              <Glyph name={selecting ? "close" : "check"} size={16} />{selecting ? "إلغاء التحديد" : "تحديد محادثات"}
            </button>}
            <details className="group min-w-0 flex-1">
              <summary className="flex min-h-10 cursor-pointer list-none items-center justify-end gap-2 rounded-xl px-3 text-xs font-bold text-muted-foreground hover:bg-surface [&::-webkit-details-marker]:hidden"><Glyph name="menu" size={16} />المزيد <Glyph name="chevron" size={13} /></summary>
              <div className="mt-1 space-y-1 rounded-2xl bg-surface/50 p-2">
                {canResumeAll && <button type="button" onClick={() => void resumeAllAi()} disabled={resumingAll} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-right text-xs font-bold text-primary hover:bg-primary/10 disabled:opacity-50"><Glyph name="bot" size={16} />{resumingAll ? "جارٍ الإرجاع…" : "إرجاع محادثات الفريق للموظف الذكي"}</button>}
                {canResumeAll && <p className="px-2 pb-1 text-[10px] leading-5 text-muted-foreground">المحادثات ذات المتابعة المفتوحة أو إيقاف الأمان مستثناة.</p>}
                <Link href="/dashboard/agent" className="block rounded-lg px-2 py-2 text-xs font-semibold hover:bg-surface">إعدادات الموظف الذكي</Link>
                {canManagePrivacy && <Link href="/dashboard/settings/privacy" className="block rounded-lg px-2 py-2 text-xs font-semibold hover:bg-surface">الخصوصية وإدارة البيانات</Link>}
              </div>
            </details>
          </div>
          {selecting && <section aria-label="إجراءات المحادثات المحددة" className="mb-3 rounded-2xl bg-surface/60/50 p-3 text-xs">
            <div className="flex items-center justify-between gap-2"><strong>{privacySelection.length} محادثة محددة</strong><span className="text-muted-foreground">الحد 25</span></div>
            <p className="mt-1 leading-5 text-muted-foreground">اختار المحادثات المراد إخفاؤها ومنع رسائلها المستقبلية من الظهور في درڤو.</p>
            <button type="button" disabled={!privacySelection.length || privacyBusy} onClick={() => void changePrivacy("remove", privacySelection)} className="mt-2 w-full rounded-lg border border-destructive/30 px-3 py-2 font-bold text-destructive hover:bg-destructive/10 disabled:opacity-40">{privacyBusy ? "جاري الإزالة…" : "إزالة المحدد ومنع إعادة الظهور"}</button>
            <p className="mt-1 text-[10px] text-muted-foreground">الإزالة لا تحذف الرسائل من واتساب.</p>
          </section>}
          {bulkFeedback && <p role="status" className="mb-2 rounded-lg bg-success-soft px-3 py-2 text-xs font-semibold text-success">{bulkFeedback}</p>}
          <div className="flex h-12 items-center gap-2.5 rounded-full border border-border/60 bg-card/60 px-4 backdrop-blur transition-colors focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-ring/25 motion-reduce:transition-none">
            <Glyph name="search" size={19} className="shrink-0 text-muted-foreground" />
            <input
              ref={searchInput} type="search" value={searchText}
              onChange={e => setSearchText(e.target.value)}
              placeholder="ابحث بالاسم أو الرقم..."
              aria-label="بحث في جميع المحادثات"
              className="h-full min-w-0 flex-1 bg-transparent text-sm font-medium text-foreground outline-none placeholder:text-muted-foreground"
            />
            {searchText ? <button type="button" title="مسح البحث" aria-label="مسح البحث" onClick={() => setSearchText("")} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"><Glyph name="close" size={16} /></button> : <kbd className="hidden text-[10px] text-muted-foreground lg:block">Ctrl K</kbd>}
          </div>
          <div className="mt-2 flex gap-5 overflow-x-auto border-b border-border/60 [mask-image:linear-gradient(to_right,transparent,black_28px)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="فلاتر المحادثات">
            {actionFilters.map(item => (
              <button
                key={item.id} type="button" onClick={() => { setPrivacySelection(null); setFilter(item.id); }}
                aria-pressed={filter === item.id}
                className={
                  "relative flex min-h-11 shrink-0 items-center gap-1.5 py-2 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none " +
                  (filter === item.id
                    ? "font-black text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full after:bg-primary after:shadow-[0_0_12px_var(--primary)]"
                    : item.id === "REVIEW" && (item.count ?? 0) > 0
                      ? "font-bold text-warning hover:text-warning/80"
                      : "font-semibold text-muted-foreground hover:text-foreground")
                }
              >
                {item.label}
                {item.count !== undefined ? <span className="rounded-full bg-surface/80 px-1.5 py-0.5 text-[10px] font-bold tabular-nums">{item.count}</span> : null}
              </button>
            ))}
          </div>
          {browsingOlder && (filter === "REVIEW" || filter === "FOLLOW_UP") && <button type="button" onClick={() => void loadFirstPage()} className="mt-2 text-xs font-bold text-primary hover:underline">بتعرض محادثات أقدم — تحديث القائمة</button>}
          {filter === "REVIEW" && <p className="mt-2 text-[10px] leading-5 text-muted-foreground">الرسائل اللي تحتاج ردك أو تعذر الرد عليها أو تحتاج مراجعة أمان.</p>}
          {filter === "FOLLOW_UP" && <p className="mt-2 text-[10px] leading-5 text-muted-foreground">حالات المتابعة المفتوحة مع الفريق، مش كل حالات تعطل الرد الآلي.</p>}
          {filter === "AUTO" && <p className="mt-2 text-[10px] leading-5 text-muted-foreground">محادثات في وضع الرد الآلي؛ حالة تشغيل الرد لكل محادثة موضحة تحت اسم العميل.</p>}
        </header>

        {error && !selectedId ? <div role="alert" className="border-b border-destructive/25 bg-destructive-soft px-4 py-2 text-xs font-semibold text-destructive">{error}</div> : null}
        <div ref={listScroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]" aria-live="polite">
          {loadingList && grouped.length === 0 ? (
            <div className="space-y-1 p-3" aria-label="جاري تحميل المحادثات">
              {Array.from({ length: 7 }, (_,i) => <div key={i} className="flex animate-pulse gap-3 rounded-xl p-3 motion-reduce:animate-none"><span className="h-11 w-11 rounded-full bg-surface" /><span className="flex-1 space-y-2 pt-1"><span className="block h-3 w-1/2 rounded bg-surface" /><span className="block h-2 w-5/6 rounded bg-surface" /></span></div>)}
            </div>
          ) : grouped.length === 0 ? (
            <div className="flex flex-col items-start px-5 py-8">
              <BrandImage name="employeeNightShift" className="mb-5 aspect-[16/10] w-full ring-1 ring-border/50" />
              <p className="font-display text-xl font-black">{debouncedSearch ? "مفيش نتائج مطابقة" : filter === "REVIEW" ? "مفيش محادثات بحاجة لمراجعتك" : filter === "FOLLOW_UP" ? "مفيش حالات متابعة مفتوحة" : "مفيش محادثات في الفلتر ده"}</p>
              <p className="mt-1.5 text-sm leading-7 text-muted-foreground">جرّب اسم تاني أو غيّر الفلتر لعرض محادثات أكتر.</p>
              {(debouncedSearch || filter !== "ALL") && <button type="button" onClick={() => { setSearchText(""); setFilter("ALL"); }} className="mt-4 min-h-11 rounded-full bg-primary/10 px-5 py-2 text-sm font-black text-primary transition-colors hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">اعرض الكل</button>}
            </div>
          ) : (
            <ul>
              {grouped.map(c => {
                const active = selectedId === c.conversationId;
                const s = conversationStatus(c);
                // The default AI state stays visually quiet; exceptions deserve a
                // named label instead of relying on color-only dots.
                const showOwnership = c.hasOpenEscalation || c.aiMode !== "AUTO" ||
                  ["DISABLED", "FAILED", "REPLYING"].includes(c.aiReplyHealth?.state ?? "");
                return (
                  <li key={c.conversationId} className="flex items-center">
                    {privacySelection !== null && <input type="checkbox" aria-label={"تحديد " + contactLabel(c)} className="mx-3 h-4 w-4 shrink-0 accent-primary" checked={privacySelection.includes(c.conversationId)} disabled={privacyBusy || !c.contactPhoneNormalized || (!privacySelection.includes(c.conversationId) && privacySelection.length >= 25)} onChange={() => toggleSelection(c)} />}
                    <button
                      type="button" onClick={() => selecting ? toggleSelection(c) : selectConversation(c.conversationId)}
                      aria-current={!selecting && active ? "true" : undefined}
                      aria-pressed={selecting ? Boolean(privacySelection?.includes(c.conversationId)) : undefined}
                      disabled={selecting && (privacyBusy || !c.contactPhoneNormalized || (!privacySelection?.includes(c.conversationId) && (privacySelection?.length ?? 0) >= 25))}
                      className={
                        "group mx-2 my-0.5 flex min-h-[72px] min-w-0 flex-1 items-center gap-3 rounded-2xl border border-transparent px-3 py-3 text-right transition-colors hover:bg-card/70 focus-visible:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring motion-reduce:transition-none " +
                        (active ? "border-primary/30 bg-primary/[0.08] backdrop-blur " : s.attention ? "border-warning/25 bg-warning-soft/35 backdrop-blur " : "") +
                        (c.unread ? " font-bold" : "")
                      }
                    >
                      <Avatar c={c} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate text-[15px] font-bold" dir="auto">{contactLabel(c)}</span>
                          {!c.contactDisplayName?.trim() && contactPhoneLabel(c) ? <bdi dir="ltr" className="shrink-0 text-[11px] font-medium text-muted-foreground">{contactPhoneLabel(c)}</bdi> : null}
                          {c.isPinned && <span title="محادثة مثبتة" aria-label="محادثة مثبتة" className="text-primary"><Glyph name="pin" size={14} /></span>}
                          {s.attention ? (
                            <span className={"h-2 w-2 shrink-0 rounded-full " + s.dot} title={s.label} aria-label={s.label} />
                          ) : null}
                          <time className={
                            "shrink-0 text-[10px] tabular-nums " +
                            (c.unread ? "font-bold text-primary" : "font-medium text-muted-foreground")
                          }>{timeLabel(c.lastMessageAtUtc, true)}</time>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <p className={
                            "min-w-0 flex-1 truncate text-[12.5px] leading-5 " +
                            (c.unread ? "text-foreground" : "text-muted-foreground")
                          } dir="auto">
                            {c.lastMessageDirection === "OUTBOUND" ? <Glyph name="sent" size={12} className="me-1 inline shrink-0 text-primary" /> : null}
                            {c.lastMessagePreview?.trim() || "مرفق أو رسالة بدون نص"}
                          </p>
                          {c.unread ? <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-primary shadow-[0_0_10px_var(--primary)]" aria-label="رسالة غير مقروءة" title="رسالة غير مقروءة" /> : null}
                        </div>
                        {showOwnership && (
                          <span className={"mt-1 inline-flex items-center gap-1 text-[10px] font-semibold " + s.color}>
                            <span aria-hidden="true" className={"h-1.5 w-1.5 shrink-0 rounded-full " + s.dot} />
                            {s.label}
                          </span>
                        )}
                        {(s.attention || c.aiReplyHealth?.state === "DISABLED" || c.aiReplyHealth?.reason === "AI_DISABLED") && <p className="mt-0.5 truncate text-[10px] leading-4 text-muted-foreground" title={s.detail}>{s.detail}</p>}
                        {s.attention && !showOwnership && <span className="sr-only">{s.label}</span>}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div ref={listSentinel} className="flex min-h-10 items-center justify-center px-4 text-[11px] text-muted-foreground">
            {loadingMore ? "بنحمّل شاتات أكتر..." : hasMore ? (
              <button type="button" className="w-full py-3 font-bold hover:text-primary" onClick={() => void loadNextPage()}>عرض محادثات أقدم</button>
            ) : grouped.length > 0 ? (
              filter === "ALL" && !debouncedSearch ? "كل المحادثات المحفوظة ظهرت" : "نهاية النتائج"
            ) : null}
          </div>
        </div>
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-t border-border/60 px-5 text-[11px] text-muted-foreground">
          <span>{filter === "ALL" && !debouncedSearch ? "معروض " + loadedCount + " من " + counts.total : "معروض " + loadedCount + " نتيجة"}</span>
          {(counts.review ?? failedCount) > 0 ? <button type="button" onClick={() => { setPrivacySelection(null); setFilter("REVIEW"); }} className="font-bold text-warning hover:underline">{counts.review ?? failedCount} بحاجة لمراجعتك{counts.review === undefined ? " من المعروض" : ""}</button> : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-success" />متابعة مباشرة</span>}
        </div>
      </aside>

      <main className={
        "relative h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-transparent " +
        (mobileThread ? "flex" : "hidden md:flex")
      } aria-label="محتوى المحادثة">
        {selected && status ? (
          <>
            <header className="z-10 flex h-[68px] shrink-0 items-center justify-between gap-3 border-b border-border/50 bg-background/70 px-3 backdrop-blur-xl sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <button type="button" onClick={() => setMobileThread(false)} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:hidden" aria-label="رجوع لقائمة المحادثات"><Glyph name="back" /></button>
                <Avatar c={selected} size="sm" />
                <div className="min-w-0">
                  <h2 className="truncate text-[15px] font-bold">{contactLabel(selected)}</h2>
                  <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                    <span className={"h-1.5 w-1.5 shrink-0 rounded-full " + status.dot} />
                    <span className={"truncate " + status.color}>{status.label}</span>
                    {contactPhoneLabel(selected) && <bdi dir="ltr" className="hidden shrink-0 opacity-75 sm:inline">{contactPhoneLabel(selected)}</bdi>}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {selected.aiMode !== "AUTO" && !selected.hasOpenEscalation && !escalation ? (
                  <button
                    type="button" onClick={() => void resumeAi()} disabled={resuming}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-primary px-4 text-[11px] font-black text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none"
                  >
                    <Glyph name="spark" size={16} /><span className="hidden sm:inline">{resuming ? "جارٍ التشغيل" : "تشغيل الرد الآلي"}</span><span className="sm:hidden">AI</span>
                  </button>
                ) : !escalation && !selected.hasOpenEscalation && !status.attention && selected.aiReplyHealth?.state !== "DISABLED" && selected.aiReplyHealth?.reason !== "AI_DISABLED" ? <div className="hidden items-center gap-2 rounded-full border border-success/30 bg-success-soft/60 py-1 pe-3 ps-1 text-[10px] font-bold text-success backdrop-blur sm:flex"><BrandImage name="employeeAtWork" className="h-7 w-7 rounded-full ring-1 ring-success/40" />{status.label}<span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-success shadow-[0_0_8px_var(--success)] motion-reduce:animate-none" /></div> : null}
                {!escalation && !selected.hasOpenEscalation ? (
                  <button type="button" onClick={() => void escalateConversation()} disabled={escalating}
                    className="min-h-10 rounded-full bg-warning-soft px-4 py-2 text-[11px] font-black text-warning transition-colors hover:bg-warning-soft/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none"
                    title="فتح متابعة للفريق وإخطار المالك">طلب متابعة</button>
                ) : null}
                <ActionIcon name="info" title="تفاصيل العميل" active={detailsOpen} onClick={() => setDetailsOpen(v => !v)} />
              </div>
            </header>

            {escalation && (
              <details className="group mx-3 mt-3 shrink-0 overflow-hidden rounded-[20px] border border-warning/30 bg-warning-soft/35 backdrop-blur sm:mx-5" aria-label="متابعة العميل">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-xs [&::-webkit-details-marker]:hidden sm:px-5">
                  <span className={"h-2 w-2 shrink-0 rounded-full " +
                    (escalation.phase === "NEEDS_ATTENTION" ? "bg-warning" : "bg-info")} />
                  <strong className="text-foreground">متابعة العميل</strong>
                  <span className="truncate text-muted-foreground">
                    {escalation.phase === "IN_PROGRESS" ? "جاري التعامل — بدأ رد بشري بالفعل"
                      : escalation.phase === "WAITING_CUSTOMER" ? "بانتظار رد العميل"
                      : "بحاجة لمراجعتك"}
                  </span>
                  <span className="ms-auto shrink-0 text-[10px] font-bold text-primary">التفاصيل</span>
                  <Glyph name="chevron" size={14} className="shrink-0 text-muted-foreground transition-transform group-open:-rotate-90" />
                </summary>
                <div className="space-y-3 border-t border-warning/20 px-4 py-3 text-xs sm:px-5">
                  <p className="font-bold text-foreground">سبب المتابعة</p>
                  <p className="whitespace-pre-wrap break-words leading-6 text-muted-foreground">
                    {escalation.reasonCode === "CUSTOMER_REQUEST"
                      ? "العميل طلب التواصل مع مسؤول."
                      : escalation.reason?.trim() || "محادثة محتاجة متابعة من الفريق."}
                  </p>
                  <p className="leading-6 text-muted-foreground">
                    {escalation.lastHumanReplyAtUtc
                      ? "اتسجل رد بشري؛ الحالة هتتحدث تلقائيًا حسب رد العميل. الرد مش معناه إن المشكلة اتحلت."
                      : "لسه مفيش رد بشري مؤكد للحالة. هنكتفي برسالة استلام واحدة بدل الاعتذارات المتكررة."}
                  </p>
                  {followUpEvents.length > 0 ? (
                    <details className="rounded-lg bg-card p-2.5">
                      <summary className="cursor-pointer font-bold">سجل المتابعة ({followUpEvents.length})</summary>
                      <ul className="mt-2 space-y-2 text-muted-foreground">
                        {followUpEvents.map((event, index) => (
                          <li key={event.at + index} className="flex items-center justify-between gap-2">
                            <span>{event.type === "HUMAN_REPLIED" ? "المسؤول رد" :
                              event.type === "CUSTOMER_REPLIED" ? "العميل رد — محتاج متابعة" :
                              event.type === "CUSTOMER_CONFIRMED_RESOLVED" ? "العميل أكد الحل" :
                              event.type === "MANUALLY_ACKNOWLEDGED" ? "تم استلام المتابعة" :
                              event.type === "MANUALLY_RESOLVED" ? "إغلاق يدوي" : "تحديث حالة المتابعة"}</span>
                            <time className="shrink-0" dir="ltr">{new Date(event.at).toLocaleString("ar-EG-u-nu-latn")}</time>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
                    <button type="button" onClick={() => textArea.current?.focus()} className="rounded-lg bg-primary px-3 py-2 font-bold text-primary-foreground">رد الآن</button>
                    {escalation.status === "OPEN" ? (
                      <button type="button" disabled={escalating} onClick={() => void updateEscalation("ACKNOWLEDGED")}
                        className="font-bold text-primary underline-offset-2 hover:underline disabled:opacity-50">
                        استلام المتابعة
                      </button>
                    ) : null}
                    <button type="button" disabled={escalating} onClick={() => void updateEscalation("RESOLVED")}
                      className="font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50">
                      تم الحل
                    </button>
                  </div>
                </div>
              </details>
            )}
            {(error || notice) && <div className="z-10 shrink-0 border-b border-border bg-card px-4 py-2 text-xs">
              {error && <p role="alert" className="font-bold text-destructive">{error}</p>}
              {notice && <p role="status" className="font-bold text-primary">{notice}</p>}
            </div>}
            {!escalation && (status.attention || selected.aiReplyHealth?.state === "DISABLED" || selected.aiReplyHealth?.reason === "AI_DISABLED") && (
              <section aria-label="حالة الرد على المحادثة" className={"mx-3 mt-3 shrink-0 rounded-[20px] border px-4 py-3 backdrop-blur sm:mx-5 " + (status.attention ? "border-warning/30 bg-warning-soft/35" : "border-border/60 bg-card/60")}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className={"flex items-center gap-2 text-xs font-bold " + (status.attention ? "text-warning" : "text-muted-foreground")}><Glyph name={status.attention ? "alert" : "info"} size={16} />{status.label}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{status.detail}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => textArea.current?.focus()} className="min-h-9 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground hover:bg-primary-hover">رد الآن</button>
                    {(selected.aiReplyHealth?.state === "DISABLED" || selected.aiReplyHealth?.reason === "AI_DISABLED") ? <Link href="/dashboard/agent" className="inline-flex min-h-9 items-center rounded-lg border border-border px-3 text-xs font-bold hover:bg-surface">إعدادات الرد</Link> :
                      selected.aiMode === "AUTO" && !selected.hasOpenEscalation && <button type="button" onClick={() => void checkLastAiDelivery()} disabled={checkingAi} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-bold hover:bg-surface disabled:opacity-50"><Glyph name="refresh" size={14} />{checkingAi ? "جاري الفحص…" : "فحص آخر رد"}</button>}
                  </div>
                </div>
              </section>
            )}

            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div
                ref={messageScroller}
                onScroll={e => {
                  const el = e.currentTarget;
                  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 135;
                  shouldStickBottom.current = nearBottom;
                  setShowScrollDown(!nearBottom);
                }}
                className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-5 [scrollbar-width:thin] sm:px-8 lg:px-10"
                style={{
                  backgroundColor: "transparent",
                  backgroundImage: "radial-gradient(640px 360px at 50% -6%, color-mix(in srgb, var(--primary) 9%, transparent), transparent 65%), radial-gradient(circle at 2px 2px, color-mix(in srgb, var(--foreground) 4%, transparent) 1px, transparent 0)",
                  backgroundSize: "34px 34px",
                }}
                aria-label="رسائل المحادثة"
              >
                <div className="mx-auto flex min-h-full max-w-[900px] flex-col">
                  {loadingThread ? <DrvoLoading variant="inline" label="بنفتح المحادثة…" className="m-auto max-w-xs" />
                    : messages.length === 0 ? <div className="m-auto flex max-w-[320px] flex-col items-center rounded-[24px] border border-border/50 bg-card/60 p-5 text-center text-sm text-muted-foreground backdrop-blur"><BrandImage name="employeeNightShift" className="mb-4 aspect-[16/10] w-full" />لسه مفيش رسائل محفوظة للمحادثة دي.</div>
                      : <>
                          {hasOlder ? (
                            <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder} className="mx-auto mb-5 rounded-full bg-card/90 px-5 py-2 text-[11px] font-bold text-primary hover:bg-primary/10">
                              {loadingOlder ? "بنحمّل الأقدم..." : "تحميل رسائل أقدم"}
                            </button>
                          ) : <p className="mb-4 text-center text-[10px] text-muted-foreground">بداية السجل المحفوظ</p>}
                          {messages.map((m, index) => {
                            const outgoing = m.direction === "OUTBOUND";
                            const showDay = index === 0 || messageDayKey(messages[index - 1]) !== messageDayKey(m);
                            return (
                              <div key={m.messageId}>
                                {showDay && <div className="my-5 flex justify-center"><span className="rounded-full border border-border/50 bg-card/70 px-3 py-1.5 text-[10px] font-bold text-muted-foreground backdrop-blur">{messageDay(m)}</span></div>}
                                <div className={"mb-2 flex " + (outgoing ? "justify-start" : "justify-end")}>
                                  <article id={"message-" + m.messageId} dir="rtl" className={
                                    "min-w-0 max-w-[88%] rounded-[20px] px-4 py-2.5 backdrop-blur sm:max-w-[72%] " +
                                    (outgoing
                                      ? "rounded-tr-[4px] border border-primary/25 bg-whatsapp-bubble/85 text-whatsapp-bubble-text shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_10%,transparent)]"
                                      : "rounded-tl-[4px] border border-border/60 bg-card/75 text-foreground")
                                  }>
                                    {outgoing && (
                                      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-bold opacity-70">
                                        {m.origin === "AI" && <BrandImage name="employeeAtWork" className="h-4 w-4 rounded-full ring-1 ring-primary/40" />}
                                        {m.origin === "AI" ? "الموظف الذكي" : m.origin === "HUMAN" ? (m.actorName || "الفريق") : m.origin === "SYSTEM" && m.actorName === "OTP" ? "رمز تحقق · النظام" : m.origin === "SYSTEM" ? "النظام" : "من واتساب"}
                                      </div>
                                    )}
                                    {m.isHistorical && <span className="mb-1 block text-[9px] opacity-65">من سجل واتساب السابق</span>}
                                    {m.quotedProviderMessageId && (
                                      <div className="mb-2 rounded-lg border-s-2 border-s-primary bg-foreground/5 px-2 py-1 text-[11px]">
                                        <span className="opacity-60">رد على رسالة سابقة</span>
                                        <p className="truncate" dir="auto">{messages.find(prev =>
                                          prev.providerMessageId === m.quotedProviderMessageId ||
                                          prev.providerMessageId?.endsWith("_" + m.quotedProviderMessageId)
                                        )?.textContent || "الرسالة المشار إليها"}</p>
                                      </div>
                                    )}
                                    {m.contentType !== "TEXT" && m.contentType !== "UNKNOWN" && (
                                      <div className="mb-2 min-w-0 rounded-lg bg-foreground/5 p-2 text-xs">
                                        <p className="font-bold">{m.contentType === "IMAGE" ? "صورة" :
                                          m.contentType === "VIDEO" ? "فيديو" :
                                          m.contentType === "AUDIO" ? "رسالة صوتية" :
                                          m.contentType === "DOCUMENT" ? "ملف" : "ملصق"}</p>
                                        {m.mediaFileName && <p className="max-w-[250px] truncate" dir="auto">{m.mediaFileName}</p>}
                                        {m.mediaAvailable ? (
                                          <div className="mt-2">
                                            {m.contentType === "IMAGE" || m.contentType === "STICKER" ? (
                                              <a href={"/api/inbox/media/" + m.messageId} target="_blank" rel="noreferrer">
                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                <img src={"/api/inbox/media/" + m.messageId}
                                                  alt={m.mediaFileName || "صورة واتساب"} loading="lazy"
                                                  className="max-h-[290px] max-w-full rounded-lg object-contain sm:max-w-[270px]" />
                                              </a>
                                            ) : m.contentType === "AUDIO" ? (
                                              <audio controls preload="none" className="max-w-full sm:max-w-[240px]"
                                                src={"/api/inbox/media/" + m.messageId}>رسالة صوتية</audio>
                                            ) : m.contentType === "VIDEO" ? (
                                              <video controls preload="metadata" className="max-h-[290px] max-w-full rounded-lg sm:max-w-[270px]"
                                                src={"/api/inbox/media/" + m.messageId}>فيديو واتساب</video>
                                            ) : null}
                                            <a href={"/api/inbox/media/" + m.messageId} target="_blank" rel="noreferrer"
                                              className="mt-1 block rounded-sm font-bold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">فتح المرفق</a>
                                          </div>
                                        ) : <p className="mt-1 text-[10px] opacity-70">المرفق لم يُحفظ على درڤو بعد</p>}
                                      </div>
                                    )}
                                    {(m.textContent || m.contentType === "TEXT" || m.contentType === "UNKNOWN") && <p dir="auto" className="whitespace-pre-wrap break-words text-[14px] leading-[1.75]">
                                      {messageBodyDisplay({ textContent: m.textContent, contentType: m.contentType })}
                                    </p>}
                                    <div className="mt-1 flex items-center justify-end gap-1 text-[9px] opacity-60" dir="ltr">
                                      <time>{messageClock(m.providerTimestampUtc || m.receivedAtUtc)}</time>
                                      {outgoing && <span dir="rtl" title={outboundEvidenceHint(m.deliveryEvidence)} aria-label={outboundEvidenceLabel(m.deliveryEvidence) + " — " + outboundEvidenceHint(m.deliveryEvidence)}>{m.deliveryEvidence === "DELIVERED" ? "✓✓" : outboundEvidenceLabel(m.deliveryEvidence)}</span>}
                                    </div>
                                  </article>
                                </div>
                              </div>
                            );
                          })}
                        </>}
                </div>
              </div>
              {showScrollDown && <button type="button" onClick={scrollToBottom} aria-label="آخر الرسائل" title="آخر الرسائل" className="absolute bottom-3 left-4 grid h-10 w-10 place-items-center rounded-full bg-card text-primary shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"><Glyph name="arrow-down" size={18} /></button>}
            </div>

            <footer className="z-10 shrink-0 border-t border-border/50 bg-background/70 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2 backdrop-blur-xl sm:px-5">
              <div className="mx-auto flex max-w-[940px] items-end gap-2">
                <div className="flex min-h-[52px] min-w-0 flex-1 items-end gap-2 rounded-[26px] border border-border/60 bg-card/70 px-5 py-2.5 backdrop-blur transition-colors focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-ring/25 motion-reduce:transition-none">
                  <textarea
                    ref={textArea} value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onInput={e => {
                      const el = e.currentTarget;
                      el.style.height = "auto";
                      el.style.height = Math.min(el.scrollHeight, 144) + "px";
                    }}
                    rows={1} maxLength={4000}
                    aria-label="اكتب رسالة واتساب"
                    placeholder="اكتب رسالة للعميل..."
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void sendManual();
                      }
                    }}
                    className="min-h-[30px] max-h-36 w-full resize-none overflow-y-auto bg-transparent py-1 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground"
                    style={{ height: "auto" }}
                  />
                </div>
                <button
                  type="button" onClick={() => void sendManual()} disabled={sending || !draft.trim() || whatsappSendReady !== true}
                  className="grid h-[48px] w-[48px] shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-[0_0_18px_color-mix(in_srgb,var(--primary)_45%,transparent)] transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none motion-reduce:transition-none"
                  title={whatsappSendReady !== true ? "الإرسال غير متاح حتى اتصال واتساب" : !draft.trim() ? "اكتب رسالة أولًا" : "إرسال الرسالة"} aria-label="إرسال الرسالة" aria-describedby="inbox-composer-hint"
                ><Glyph name="send" size={20} /></button>
              </div>
              {whatsappSendReady !== true ? (
                <p role="status" className="mx-auto mt-2 max-w-[940px] rounded-xl border border-warning/25 bg-warning-soft/25 px-3 py-2 text-center text-xs font-semibold text-warning">
                  {whatsappSendReady === null ? "جاري التحقق من اتصال واتساب قبل الإرسال…" : "واتساب غير متصل أو الاتصال غير مؤكد. تقدر تقرأ المحادثات وتحفظ مسودتك، لكن الإرسال متوقف."}
                  <Link href="/dashboard/whatsapp" className="ms-2 underline underline-offset-2">راجع الاتصال</Link>
                </p>
              ) : null}
              <p id="inbox-composer-hint" className={"mx-auto mt-1.5 max-w-[940px] text-[11px] leading-5 " + (selected.aiMode === "AUTO" ? "font-semibold text-warning" : "text-muted-foreground")}>
                {selected.aiMode === "AUTO"
                  ? "تنبيه: الموظف الذكي بيرد دلوقتي. أول رد يدوي منك هيوقفه في المحادثة دي، وتقدر ترجّعه من زر «تشغيل الرد الآلي» فوق."
                  : selected.aiMode === "HUMAN_PAUSED"
                    ? "المحادثة مع الفريق والموظف الذكي متوقف فيها. لما تخلص رجّعه من زر «تشغيل الرد الآلي» فوق."
                    : "المحادثة محتاجة مراجعة قبل تشغيل الموظف الذكي."}
                {whatsappSendReady === true && !draft.trim() ? " اكتب رسالة عشان زر الإرسال يشتغل." : null}
                <span className="hidden sm:inline"> · Enter للإرسال، Shift + Enter لسطر جديد</span>
              </p>
            </footer>
          </>
        ) : (
          <div className="relative flex h-full flex-col justify-end overflow-hidden px-6 pb-14 sm:px-10">
            <BrandImage name="employeeAtWork" className="absolute inset-0 h-full w-full opacity-55 [border-radius:0]" imgClassName="object-[center_30%]" />
            <div aria-hidden="true" className="absolute inset-0" style={{ backgroundImage: "linear-gradient(180deg, color-mix(in srgb, var(--background) 10%, transparent), color-mix(in srgb, var(--background) 55%, transparent) 52%, var(--background) 92%)" }} />
            <div className="relative max-w-lg">
            {requestedConversationUnavailable ? (
              <>
                <h2 className="font-display text-3xl font-black leading-tight">المحادثة المطلوبة مش متاحة</h2>
                <p className="mt-3 max-w-sm text-sm leading-7 text-muted-foreground">المحادثة مش موجودة في النشاط الحالي أو اتنقلت. تقدر تفتح محادثة تانية من القائمة أو ترجع للمراجعات.</p>
                <Link href="/dashboard" className="mt-4 inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-2 text-sm font-black text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">العودة للمراجعات</Link>
              </>
            ) : (
              <>
                <p className="flex items-center gap-1.5 text-xs font-bold text-primary">
                  <span aria-hidden="true" className="drvo-live-dot" />
                  {reviewCount > 0 ? `${reviewCount.toLocaleString("ar-EG-u-nu-latn")} بحاجة لمراجعتك دلوقتي` : "الموظف الذكي متابع كل حاجة"}
                </p>
                <h2 className="mt-2 font-display text-4xl font-black leading-[1.25]">كل محادثاتك.<br />في مكان واحد.</h2>
                <p className="mt-3 max-w-sm text-sm leading-7 text-muted-foreground">افتح أي شات من القائمة، والموظف الذكي يتابع معاك أو ترد بنفسك في أي وقت.</p>
                <div className="mt-6 flex items-end gap-8">
                  <span><span className="block font-display text-[32px] font-black leading-8 tabular-nums text-primary">{counts.unread.toLocaleString("ar-EG-u-nu-latn")}</span><span className="mt-1 block text-[10px] font-bold text-muted-foreground">غير مقروء</span></span>
                  <span><span className="block font-display text-[32px] font-black leading-8 tabular-nums">{counts.total.toLocaleString("ar-EG-u-nu-latn")}</span><span className="mt-1 block text-[10px] font-bold text-muted-foreground">محادثة نشطة</span></span>
                </div>
              </>
            )}
            </div>
          </div>
        )}
      </main>

      {selected && detailsOpen && (
        <div className="fixed inset-0 z-30 bg-black/40 lg:static lg:z-auto lg:flex lg:w-[300px] lg:shrink-0 lg:bg-transparent">
          <button type="button" aria-label="إغلاق تفاصيل العميل" onClick={() => setDetailsOpen(false)} className="absolute inset-0 lg:hidden" />
          <aside className="absolute bottom-0 left-0 top-0 z-10 flex w-[min(340px,90vw)] flex-col overflow-y-auto border-r border-border/60 bg-card/85 shadow-2xl backdrop-blur-xl lg:static lg:h-full lg:w-full lg:shadow-none" aria-label="تفاصيل العميل">
            <header className="flex h-[74px] shrink-0 items-center justify-between border-b border-border px-5">
              <h3 className="text-[15px] font-bold">تفاصيل العميل</h3>
              <ActionIcon name="close" title="إغلاق" onClick={() => setDetailsOpen(false)} />
            </header>
            <div className="flex flex-col items-center border-b border-border px-6 py-8">
              <Avatar c={selected} size="lg" />
              <h4 className="mt-3 max-w-full truncate text-lg font-bold">{contactLabel(selected)}</h4>
              <p className="mt-1 text-xs text-muted-foreground">{contactPhoneLabel(selected) ? <bdi dir="ltr">{contactPhoneLabel(selected)}</bdi> : "الرقم غير متاح"}</p>
            </div>
            <div className="space-y-5 p-5">
              <div>
                <h4 className="mb-2 text-[11px] font-bold text-muted-foreground">المسؤول عن الرد</h4>
                <div className="rounded-3xl border border-border/60 bg-surface/50 p-4 backdrop-blur">
                  <p className={"flex items-center gap-2 text-sm font-bold " + status?.color}><span className={"h-2 w-2 rounded-full " + status?.dot} />{status?.label}</p>
                  <p className="mt-2 text-[11px] leading-6 text-muted-foreground">{status?.detail}</p>
                </div>
              </div>
              <div>
                <h4 className="mb-2 text-[11px] font-bold text-muted-foreground">آخر نشاط</h4>
                <p className="font-display text-2xl font-black">{timeLabel(selected.lastMessageAtUtc)}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">{selected.unread ? "في رسالة غير مقروءة" : "تم عرض الرسائل المسجلة"}</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => void updateChatMetadata("pinned", !selected.isPinned)}
                  className="min-h-11 rounded-full border border-border px-3 py-2.5 text-xs font-bold text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  {selected.isPinned ? "إلغاء التثبيت" : "تثبيت المحادثة"}
                </button>
                <button type="button" onClick={() => void updateChatMetadata("archived", !selected.isArchived)}
                  className="min-h-11 rounded-full border border-border px-3 py-2.5 text-xs font-bold text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  {selected.isArchived ? "إلغاء الأرشفة" : "أرشفة الشات"}
                </button>
              </div>
              <button
                type="button"
                onClick={() => { setDetailsOpen(false); textArea.current?.focus(); }}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-border px-3 py-3 text-xs font-bold text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              ><Glyph name="chat" size={17} />رد يدوي على العميل</button>
              {selected.aiMode !== "AUTO" && (
                <button type="button" onClick={() => void resumeAi()} disabled={resuming} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-3 py-3 text-xs font-black text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"><Glyph name="spark" size={17} />رجّع الرد التلقائي</button>
              )}
              {canManagePrivacy && <div className="space-y-2 border-t border-border pt-4"><h4 className="text-xs font-bold">خصوصية المحادثة</h4><button type="button" disabled={privacyBusy||!selected.contactPhoneNormalized} className="min-h-11 w-full rounded-full border border-border px-3 py-3 text-xs font-bold transition-colors hover:bg-surface" onClick={()=>void changePrivacy("approve",[selected.conversationId])}>اعتماد الرقم للموظف الذكي</button><button type="button" disabled={privacyBusy||!selected.contactPhoneNormalized} className="min-h-11 w-full rounded-full border border-border px-3 py-3 text-xs font-bold transition-colors hover:bg-surface" onClick={()=>void changePrivacy("private",[selected.conversationId])}>استثناء كرقم شخصي</button><button type="button" disabled={privacyBusy||!selected.contactPhoneNormalized} className="min-h-11 w-full rounded-full border border-destructive/30 px-3 py-3 text-xs font-bold text-destructive transition-colors hover:bg-destructive/10" onClick={()=>void changePrivacy("remove",[selected.conversationId])}>إزالة ومنع إعادة الظهور</button><p className="text-[10px] text-muted-foreground">الإزالة لا تمحو السجل المخزن نهائيًا أو تحذف رسائل واتساب.</p></div>}
              <div className="border-t border-border pt-5">
                <InboxCrmPanel conversationId={selected.conversationId} />
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
