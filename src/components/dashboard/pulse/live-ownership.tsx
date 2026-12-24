"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { HumanOwnedChat, HumanOwnershipSnapshot } from "@/modules/ai/human-ownership";
import { TeamChatDrawer } from "./team-chat-drawer";
import { AppIcon } from "@/components/ui/app-icon";
import { contactDisplay, maskPhone } from "@/lib/ui/format";

type InboxTeamRow = {
  conversationId: string;
  contactDisplayName: string | null;
  contactPhoneNormalized: string | null;
  awaitingHumanReply: boolean;
  aiMode: "AUTO" | "HUMAN_PAUSED" | "SAFETY_PAUSED";
};
type InboxTeamPage = {
  conversations?: InboxTeamRow[];
  hasMore?: boolean;
  error?: string;
};

export function LiveOwnership({
  initial, businessId,
}: {
  initial: HumanOwnershipSnapshot | null;
  businessId: string;
}) {
  const [snapshot, setSnapshot] = useState(initial);
  const [activeChat, setActiveChat] = useState<HumanOwnedChat | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [allChats, setAllChats] = useState<HumanOwnedChat[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [allError, setAllError] = useState("");
  const [search, setSearch] = useState("");

  const refresh = useCallback(async () => {
    const response = await fetch("/api/pulse/ownership?businessId=" + encodeURIComponent(businessId), {
      cache: "no-store", credentials: "same-origin",
    });
    if (!response.ok) return;
    const body = await response.json() as HumanOwnershipSnapshot;
    if (Number.isInteger(body.withTeam) && Array.isArray(body.chats)) setSnapshot(body);
  }, [businessId]);

  const loadAll = useCallback(async () => {
    setLoadingAll(true);
    setAllError("");
    try {
      const response = await fetch("/api/inbox/conversations?filter=HUMAN&limit=100", {
        credentials: "same-origin", cache: "no-store",
      });
      const data = await response.json() as InboxTeamPage;
      if (!response.ok) throw new Error(data.error || "تعذر تحميل قائمة الفريق");
      const chats = (data.conversations ?? [])
        .filter(item => item.aiMode === "HUMAN_PAUSED")
        .map(item => ({
          conversationId: item.conversationId,
          name: contactDisplay(item.contactDisplayName, item.contactPhoneNormalized).title,
          waitingForTeam: Boolean(item.awaitingHumanReply),
          lastInboundAtUtc: null,
        }))
        .sort((a, b) => Number(b.waitingForTeam) - Number(a.waitingForTeam));
      setAllChats(chats);
      setHasMore(Boolean(data.hasMore));
    } catch (cause) {
      setAllError(cause instanceof Error ? cause.message : "تعذر تحميل المحادثات");
    } finally {
      setLoadingAll(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 20_000);
    const onFocus = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [refresh]);

  const onChanged = useCallback(() => {
    void refresh();
    if (expanded) void loadAll();
  }, [refresh, expanded, loadAll]);

  const toggleExpanded = () => {
    if (expanded) {
      setExpanded(false);
      setSearch("");
    } else {
      setExpanded(true);
      void loadAll();
    }
  };

  const preview = snapshot?.chats.slice(0, 4) ?? [];
  const showing = expanded ? allChats ?? preview : preview;
  const filtered = useMemo(() => showing.filter(chat =>
    chat.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  ), [showing, search]);
  const inboxHref = "/dashboard/inbox?filter=HUMAN";

  return (
    <section aria-label="المحادثات مع الفريق" className="drvo-flow-section min-w-0" dir="rtl">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <div>
              <h2 className="drvo-section-title">المحادثات مع الفريق</h2>
              <p className="mt-1.5 text-[13px] leading-6 text-muted-foreground">شوف الشات ورد، وبعد الحل رجّعه للموظف الذكي من هنا.</p>
            </div>
          </div>
        </div>
        <Link href={inboxHref} className="inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 text-xs font-black text-primary hover:bg-primary/10">
          صندوق المحادثات
          <AppIcon name="arrow-up-left" className="h-3.5 w-3.5" />
        </Link>
      </header>

      {snapshot === null ? (
        <p className="py-4 text-sm text-muted-foreground">حالة محادثات الفريق غير متاحة حاليًا. الأرقام مش هتتصفّر لمجرد تعذّر التحميل.</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-y-4 [&>*+*]:border-s [&>*+*]:border-border/60">
            <div className="min-w-0 px-4 first:ps-0">
              <p className="text-xs font-bold text-muted-foreground">مع الفريق</p>
              <p className="drvo-stat-value mt-1.5">{snapshot.withTeam.toLocaleString("ar-EG-u-nu-latn")}</p>
            </div>
            <div className="min-w-0 px-4">
              <p className={"text-xs font-bold " + (snapshot.awaitingTeamReply ? "text-warning" : "text-muted-foreground")}>مستنيين رد الفريق</p>
              <p className={"drvo-stat-value mt-1.5 " + (snapshot.awaitingTeamReply ? "text-warning" : "")}>
                {snapshot.awaitingTeamReply.toLocaleString("ar-EG-u-nu-latn")}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">من اللي مع الفريق حاليًا</p>
            </div>
            <div className="min-w-0 px-4">
              <p className="text-xs font-bold text-muted-foreground">متابعة جارية</p>
              <p className="drvo-stat-value mt-1.5">{snapshot.waitingCustomer.toLocaleString("ar-EG-u-nu-latn")}</p>
            </div>
          </div>
          <div className="pt-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{expanded ? "كل المحادثات مع الفريق" : "محادثات محتاجة متابعة"}</h3>
              {snapshot.withTeam > 4 ? (
                <button type="button" aria-expanded={expanded} onClick={toggleExpanded}
                  className="min-h-9 rounded-xl px-2 text-xs font-bold text-primary hover:bg-primary/10">
                  {expanded ? "عرض أقل" : "عرض الكل (" + snapshot.withTeam.toLocaleString("ar-EG-u-nu-latn") + ")"}
                </button>
              ) : null}
            </div>
            {expanded ? (
              <div className="mb-3">
                <input type="search" value={search} onChange={event => setSearch(event.target.value)}
                  aria-label="ابحث في محادثات الفريق" placeholder="ابحث باسم العميل..."
                  className="min-h-12 w-full rounded-full bg-card px-5 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25" />
              </div>
            ) : null}
            {loadingAll ? <p role="status" className="mb-2 text-xs text-muted-foreground">بنحمّل باقي المحادثات...</p> : null}
            {allError ? <p role="alert" className="mb-2 text-xs text-warning">{allError}</p> : null}
            {snapshot.withTeam === 0 ? (
              <div className="py-4">
                <p className="text-sm font-bold">مفيش شاتات مسلّمة للفريق حاليًا</p>
                <p className="mt-1 text-[13px] text-muted-foreground">الموظف الذكي متابع المحادثات اللي اتسلّمت له.</p>
              </div>
            ) : filtered.length === 0 ? (
              <p className="py-4 text-xs text-muted-foreground">{search ? "مفيش نتائج للبحث." : "مفيش محادثات في المعاينة."}</p>
            ) : (
              <div className={"divide-y divide-border/60 " + (expanded ? "max-h-[360px] overflow-y-auto pe-1" : "")}>
                {filtered.map(chat => (
                  <button key={chat.conversationId} type="button" onClick={() => setActiveChat(chat)}
                    aria-label={"افتح محادثة " + chat.name}
                    className="group flex w-full min-w-0 items-center gap-3 py-3.5 text-right transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                      {/\p{L}/u.test(chat.name.trim()) ? chat.name.trim().charAt(0).toUpperCase() : "؟"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span dir="auto" className="block truncate text-sm font-bold">{/^[+\d][\d\s-]{6,}$/.test(chat.name.trim()) ? "عميل" : chat.name}</span>
                      {/^[+\d][\d\s-]{6,}$/.test(chat.name.trim()) ? <bdi dir="ltr" className="mt-0.5 block text-[11px] text-muted-foreground">{maskPhone(chat.name)}</bdi> : null}
                      <span className={"mt-1 block text-[11px] " + (chat.waitingForTeam ? "text-warning" : "text-muted-foreground")}>
                        {chat.waitingForTeam ? "محتاج رد من الفريق" : "جاري التعامل · لسه مع الفريق"}
                      </span>
                    </span>
                    <AppIcon name="arrow-up-left" className="h-4 w-4 shrink-0 text-primary" />
                  </button>
                ))}
              </div>
            )}
            {expanded && hasMore ? (
              <Link href={inboxHref} className="mt-3 inline-flex min-h-10 items-center gap-1.5 text-xs font-black text-primary hover:underline">
                اعرض باقي المحادثات في صندوق الوارد
                <AppIcon name="arrow-up-left" className="h-3.5 w-3.5" />
              </Link>
            ) : null}
            <p className="mt-3 text-[11px] leading-5 text-muted-foreground">
              فتح الشات أو الرد عليه مش بيقفل المتابعة تلقائيًا. التسليم للبوت بعد تأكيد الحل فقط.
            </p>
          </div>
        </>
      )}
      {activeChat ? (
        <TeamChatDrawer key={activeChat.conversationId} chat={activeChat} businessId={businessId}
          onClose={() => setActiveChat(null)} onChanged={onChanged} />
      ) : null}
    </section>
  );
}
