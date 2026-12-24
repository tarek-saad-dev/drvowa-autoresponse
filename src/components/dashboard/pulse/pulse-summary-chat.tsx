"use client";

import { useState } from "react";
import { BrandImage } from "@/components/ui/brand-image";
import { AppIcon } from "@/components/ui/app-icon";
import type { PulseSnapshot } from "@/modules/pulse/report";

type Period = PulseSnapshot["period"];
type SummaryCopy = { question: string; summary: string; handling: string | null; coverage: string | null };

export function getPulseSummaryCopy(data: PulseSnapshot | null, period: Period): SummaryCopy {
  const periodLabel = period === "month" ? "الشهر الحالي" : period === "yesterday" ? "أمس" : "اليوم";
  const question = "إيه اللي حصل " +
    (period === "month" ? "الشهر ده" : period === "yesterday" ? "أمس" : "النهارده") + "؟";
  if (!data) {
    return {
      question,
      summary: "ملخص Pulse غير متاح حاليًا. المحادثات والمتابعة ما زالوا متاحين في قائمة المحادثات.",
      handling: null,
      coverage: null,
    };
  }

  const pending = Math.max(0, data.eligible - data.analyzed);
  const actionable = data.needsAttentionFollowups + data.pendingSignals;
  const handling = data.handlingFollowups + data.handlingSignals;
  const summary = data.messages === 0
    ? "مفيش رسائل واردة جديدة خلال الفترة المختارة. طلبات المراجعة المعروضة مرتبطة بالفترة دي بس."
    : "خلال " + periodLabel + " وصلتك " + data.messages.toLocaleString("ar-EG-u-nu-latn") +
      " رسالة واردة ضمن " + data.conversations.toLocaleString("ar-EG-u-nu-latn") + " محادثة. " +
      (actionable > 0
        ? "عندك " + actionable.toLocaleString("ar-EG-u-nu-latn") + " متابعة أو إشارة محتاجة مراجعة مرتبطة بالفترة المختارة."
        : "مفيش طلبات مراجعة مفتوحة مصنفة حتى الآن.") +
      (pending > 0 ? " ولسه بيتم تحليل بعض الرسائل." : "");

  return {
    question,
    summary,
    handling: handling > 0
      ? "وفيه " + handling.toLocaleString("ar-EG-u-nu-latn") +
        " متابعة بدأ الفريق التعامل معاها بالفعل؛ مش محسوبة كطلبات محتاجة رد جديد."
      : null,
    coverage: "التصنيف المبدئي: " + data.analyzed.toLocaleString("en-US") +
      " من " + data.eligible.toLocaleString("en-US") +
      " رسالة نصية متاحة في الفترة • الحجوزات والمشتريات المعروضة استفسارات، وليست عمليات مؤكدة.",
  };
}

/**
 * Inline activity summary inside the home flow. It used to float over the
 * page (fixed launcher + popover) and covered content on mobile; now it is
 * one quiet row that expands in place, with the same factual copy.
 */
export function PulseSummaryChat({
  data,
  period,
  businessName,
}: {
  data: PulseSnapshot | null;
  period: Period;
  businessName: string;
}) {
  const [open, setOpen] = useState(false);
  const copy = getPulseSummaryCopy(data, period);

  return (
    <section aria-label="ملخص نشاطك" className="drvo-flow-section" dir="rtl">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="pulse-summary-panel"
        onClick={() => setOpen(value => !value)}
        className="flex min-h-12 w-full min-w-0 items-center gap-3 text-start focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
          <AppIcon name="spark" className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-extrabold">{copy.question}</span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            ملخص {businessName} من بيانات الفترة المختارة
          </span>
        </span>
        <AppIcon
          name="chevron"
          className={"h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none " + (open ? "-rotate-90" : "rotate-90")}
        />
      </button>
      {open ? (
        <div id="pulse-summary-panel" className="mt-5 flex min-w-0 flex-col gap-5 sm:flex-row sm:items-start">
          <BrandImage name="employeeNightShift" className="aspect-[4/3] w-full max-w-[240px] sm:w-48" />
          <div className="min-w-0 max-w-2xl space-y-3 text-sm leading-8">
            <p>{copy.summary}</p>
            {copy.handling ? <p className="text-muted-foreground">{copy.handling}</p> : null}
            {copy.coverage ? (
              <p className="text-xs leading-6 text-muted-foreground">{copy.coverage}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
