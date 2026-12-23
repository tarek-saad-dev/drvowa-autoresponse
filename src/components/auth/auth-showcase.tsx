"use client";

import { useEffect, useState } from "react";

type SceneStep = {
  id: number;
  status: string;
  customerMsg: string;
  customerTime: string;
  replyMsg: string;
  replyMeta: string;
  sourceLabel: string;
  sourceValue: string;
  handoff?: {
    title: string;
    reason: string;
  };
};

const SCENES: SceneStep[] = [
  {
    id: 0,
    status: "يرد من معلومات نشاطك",
    customerMsg: "مساء الخير، مواعيد الفرع إمتى وهل فيه حجز النهاردة؟",
    customerTime: "08:14 م",
    replyMsg: "أهلًا بيك! شغالين يوميًا من ١٠ الصبح لـ١٠ بالليل، وفيه مواعيد متاحة النهاردة بعد ٧ مساءً.",
    replyMeta: "رد تلقائي · 08:14 م",
    sourceLabel: "المرجع المستخدم",
    sourceValue: "مواعيد العمل والسياسات · محدّث",
  },
  {
    id: 1,
    status: "يتعرّف على الحالات الخاصة",
    customerMsg: "محتاج عرض سعر خاص لطلب جملة ٥٠ قطعة.",
    customerTime: "08:16 م",
    replyMsg: "تمام، هحوّل طلبك للمسؤول حالًا عشان يراجع معاك أفضل سعر للكمية دي.",
    replyMeta: "تم التصعيد · 08:16 م",
    sourceLabel: "قاعدة التحويل",
    sourceValue: "طلبات الجملة والخصومات ← إشعار المسؤول",
    handoff: {
      title: "إشعار للمسؤول",
      reason: "عميل يطلب تسعير خاص لكمية ٥٠ قطعة",
    },
  },
];

export function AuthShowcase() {
  const [active, setActive] = useState(0);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const timer = window.setInterval(() => {
      setActive((current) => (current + 1) % SCENES.length);
    }, 5200);
    return () => window.clearInterval(timer);
  }, []);

  const scene = SCENES[active] ?? SCENES[0]!;

  return (
    <div
      className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-brand-ink p-10 text-[#f7f9fc] xl:p-14"
      style={{
        ["--drafting-line" as string]: "rgb(220 227 234 / 0.085)",
        ["--drafting-ring" as string]: "rgb(220 227 234 / 0.09)",
      }}
    >
      {/* Signature architectural drafting lines: macro 3x3 grid + concentric focus rings */}
      <div aria-hidden="true" className="drvo-drafting-grid" />
      <div aria-hidden="true" className="drvo-focus-rings" />

      {/* Top quiet statement */}
      <div className="relative z-10 flex items-center justify-between gap-4 border-b border-white/10 pb-5">
        <span className="text-xs font-semibold text-[#bac5d0]">مساحة عمل واتساب</span>
        <div className="flex items-center gap-1.5" role="tablist" aria-label="أمثلة المحادثة">
          {SCENES.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active === idx}
              aria-label={item.status}
              onClick={() => setActive(idx)}
              className={
                active === idx
                  ? "h-1.5 w-7 rounded-full bg-brand-signal transition-[width,background-color] duration-200 [transition-timing-function:var(--ease-out)]"
                  : "h-1.5 w-2 rounded-full bg-white/25 transition-[width,background-color] duration-200 hover:bg-white/45"
              }
            />
          ))}
        </div>
      </div>

      {/* Centered animated conversation centerpiece */}
      <div className="relative z-10 my-auto py-8">
        <div className="mx-auto w-full max-w-[420px]">
          <div className="mb-4 flex items-center justify-between text-xs text-[#bac5d0]">
            <span className="inline-flex items-center gap-2 font-semibold text-[#f7f9fc]">
              <span className="h-2 w-2 rounded-full bg-brand-signal" aria-hidden="true" />
              {scene.status}
            </span>
            <span className="text-[11px] text-[#bac5d0]/80">مثال حي</span>
          </div>

          <div
            key={scene.id}
            className="ui-popover-enter rounded-2xl border border-white/12 bg-brand-carbon p-5 shadow-[0_24px_64px_rgba(0,0,0,0.45)]"
          >
            {/* Header inside device frame */}
            <div className="flex items-center justify-between border-b border-white/8 pb-3.5">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-[#243728] text-xs font-bold text-brand-signal">
                  D
                </span>
                <div>
                  <p className="text-sm font-bold text-[#f7f9fc]">مساعد نشاطك</p>
                  <p className="text-[11px] text-[#bac5d0]">واتساب · متصل</p>
                </div>
              </div>
              <span className="rounded-md border border-white/10 bg-brand-ink px-2.5 py-1 text-[11px] font-semibold text-brand-signal">
                نشط
              </span>
            </div>

            {/* Messages */}
            <div className="mt-4 space-y-3">
              <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-[#1b242e] px-3.5 py-2.5 text-[13px] leading-6 text-[#f7f9fc]">
                <p>{scene.customerMsg}</p>
                <span className="mt-1 block text-left text-[10px] text-[#bac5d0]">
                  {scene.customerTime}
                </span>
              </div>

              <div className="ms-auto max-w-[88%] rounded-2xl rounded-tl-sm border border-brand-deep-green/50 bg-[#1b3423] px-3.5 py-2.5 text-[13px] leading-6 text-[#e6fbe1]">
                <p>{scene.replyMsg}</p>
                <span className="mt-1 block text-left text-[10px] text-[#a3f78d]">
                  {scene.replyMeta}
                </span>
              </div>
            </div>

            {/* Knowledge source or Handoff strip */}
            {scene.handoff ? (
              <div className="mt-4 rounded-xl border border-[#59353b] bg-[#2a171b] px-3.5 py-2.5">
                <p className="text-xs font-bold text-[#ffa49e]">{scene.handoff.title}</p>
                <p className="mt-0.5 text-[11px] text-[#dfb5b4]">{scene.handoff.reason}</p>
              </div>
            ) : (
              <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-brand-ink/80 px-3.5 py-2.5 text-[11px]">
                <span className="text-[#bac5d0]">{scene.sourceLabel}</span>
                <span className="font-semibold text-[#e6fbe1]">{scene.sourceValue}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom editorial caption */}
      <div className="relative z-10 border-t border-white/10 pt-5">
        <p className="text-base font-bold leading-7 text-[#f7f9fc]">
          معلوماتك وأسلوبك في الرد، والقرار دايمًا في إيدك.
        </p>
        <p className="mt-1 text-xs leading-6 text-[#bac5d0]">
          راجع المحادثات، حدّث معرفة المساعد، وتدخّل في أي لحظة من مكان واحد.
        </p>
      </div>
    </div>
  );
}
