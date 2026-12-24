import Link from "next/link";

import { relativeActivityLabel } from "@/lib/dashboard/relative-time";
import { BrandImage } from "@/components/ui/brand-image";
import { AppIcon } from "@/components/ui/app-icon";
import { maskPhone } from "@/lib/ui/format";
import { cn } from "@/lib/utils/cn";

export type OverviewConversation = {
  conversationId: string;
  contactDisplayName: string | null;
  contactPhoneNormalized: string | null;
  lastMessagePreview: string | null;
  lastMessageAtUtc: Date | string | null;
  unread: boolean;
  statusLabel: string | null;
  statusTone: "neutral" | "attention" | "ok";
};

function contactLabel(conversation: OverviewConversation): string {
  return conversation.contactDisplayName?.trim() || "عميل واتساب";
}

function initial(conversation: OverviewConversation): string {
  const name = conversation.contactDisplayName?.trim() ?? "";
  const letter = name.match(/\p{L}/u)?.[0];
  return letter ? letter.toUpperCase() : "؟";
}

export function RecentConversations({
  conversations,
  whatsappConnected,
}: {
  conversations: OverviewConversation[];
  whatsappConnected: boolean;
}) {
  return (
    <section aria-label="آخر المحادثات" className="drvo-flow-section min-w-0">
      <div className="mb-2 flex items-end justify-between gap-3">
        <h2 className="drvo-section-title">آخر المحادثات</h2>
        <Link
          href="/dashboard/inbox"
          className="text-xs font-black text-primary transition hover:text-primary-hover"
        >
          عرض كل المحادثات
          <AppIcon name="arrow-left" className="ms-1 inline h-3.5 w-3.5" />
        </Link>
      </div>

      {conversations.length === 0 ? (
        <div className="flex flex-col items-start gap-5 py-5 sm:flex-row sm:items-center">
          <BrandImage name="employeeNightShift" className="aspect-[4/3] w-full max-w-[260px] rounded-[1.375rem] ring-1 ring-[var(--glass-border)] sm:w-52" imgClassName="object-[center_30%]" />
          <div>
          <p className="font-display text-lg font-extrabold">لسه مفيش محادثات</p>
          <p className="mt-1.5 text-sm leading-7 text-muted-foreground">
            أول رسالة واتساب هتظهر هنا تلقائيًا.
          </p>
          {!whatsappConnected ? (
            <Link
              href="/dashboard/whatsapp"
              className="mt-4 inline-block text-sm font-black text-primary"
            >
              اربط واتساب
              <AppIcon name="arrow-left" className="ms-1 inline h-4 w-4" />
            </Link>
          ) : null}
          </div>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--hairline)]">
          {conversations.map((conversation) => (
            <li key={conversation.conversationId}>
              <Link
                href={`/dashboard/inbox?conversationId=${encodeURIComponent(conversation.conversationId)}`}
                className="-mx-3 flex items-center gap-3 rounded-2xl px-3 py-3.5 transition hover:bg-surface/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-black text-primary ring-1 ring-primary/25">
                  <span dir="auto">{initial(conversation)}</span>
                  {conversation.unread ? (
                    <span
                      className="absolute start-0 top-0 h-2.5 w-2.5 rounded-full bg-primary shadow-[0_0_10px_var(--primary)] ring-2 ring-background"
                      aria-label="غير مقروء"
                    />
                  ) : null}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <span
                      dir="auto"
                      className={cn(
                        "truncate text-sm",
                        conversation.unread ? "font-black" : "font-bold",
                      )}
                    >
                      {contactLabel(conversation)}
                    </span>
                    <time className="shrink-0 text-[11px] text-muted-foreground">
                      {relativeActivityLabel(conversation.lastMessageAtUtc)}
                    </time>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <p
                      dir="auto"
                      className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                    >
                      {conversation.lastMessagePreview?.trim() || "محادثة جديدة"}
                    </p>
                    {!conversation.contactDisplayName?.trim() && conversation.contactPhoneNormalized ? (
                      <bdi dir="ltr" className="shrink-0 text-[11px] text-muted-foreground">{maskPhone(conversation.contactPhoneNormalized)}</bdi>
                    ) : null}
                    {conversation.statusLabel ? (
                      <span
                        className={cn(
                          "shrink-0 text-[10px] font-bold",
                          conversation.statusTone === "attention"
                            && "text-warning",
                          conversation.statusTone === "ok"
                            && "text-success",
                          conversation.statusTone === "neutral"
                            && "text-muted-foreground",
                        )}
                      >
                        {conversation.statusLabel}
                      </span>
                    ) : null}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!whatsappConnected && conversations.length > 0 ? (
        <p className="mt-3 text-xs leading-6 text-muted-foreground">
          المحادثات المحفوظة متاحة للقراءة. الإرسال يحتاج اتصال واتساب نشط.
        </p>
      ) : null}
    </section>
  );
}
