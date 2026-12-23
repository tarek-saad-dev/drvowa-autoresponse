"use client";

import { useMemo, useState } from "react";

import { KnowledgeCopilot } from "@/components/dashboard/knowledge-copilot";
import { KnowledgeManager } from "@/components/dashboard/knowledge-manager";
import { Button } from "@/components/ui/button";
import { knowledgeCategoryLabel } from "@/lib/ui/labels";
import type { KnowledgeItem } from "@/types/domain";

export function KnowledgePageClient({
  items,
  activeCount,
  activeLimit,
}: {
  items: KnowledgeItem[];
  activeCount: number;
  activeLimit: number | null;
}) {
  const [mode, setMode] = useState<"ai" | "manual">("ai");

  const categorySummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (!item.isActive) continue;
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    }
    return [
      "ABOUT",
      "SERVICE",
      "LOCATION_INFO",
      "POLICY",
      "FAQ",
      "CUSTOM",
    ].map((category) => ({
      category,
      label: knowledgeCategoryLabel(category),
      count: counts.get(category) ?? 0,
    }));
  }, [items]);

  const missingSuggestions = useMemo(() => {
    const byCategory = new Map(
      categorySummary.map((item) => [item.category, item.count]),
    );
    const suggestions: Array<{ title: string; description: string }> = [];
    if ((byCategory.get("SERVICE") ?? 0) === 0) {
      suggestions.push({
        title: "الخدمات والأسعار",
        description: "علّمه بتقدموا إيه وسعر كل خدمة.",
      });
    }
    if ((byCategory.get("LOCATION_INFO") ?? 0) === 0) {
      suggestions.push({
        title: "الفروع والمواعيد",
        description: "ضيف أماكن الفروع وساعات العمل.",
      });
    }
    if ((byCategory.get("POLICY") ?? 0) === 0) {
      suggestions.push({
        title: "السياسات",
        description: "الحجز، الإلغاء، التأخير وأي قواعد مهمة.",
      });
    }
    if ((byCategory.get("FAQ") ?? 0) === 0) {
      suggestions.push({
        title: "أسئلة العملاء",
        description: "ضيف أكتر الأسئلة اللي بتتكرر كل يوم.",
      });
    }
    return suggestions.slice(0, 3);
  }, [categorySummary]);

  const health = useMemo(() => {
    if (activeCount === 0) {
      return {
        label: "لسه محتاج يتعلم",
        description: "ضيف أول معلومات عن البيزنس عشان يبدأ يرد بثقة.",
        tone: "border-warning/20 bg-warning-soft/45",
      };
    }
    if (activeCount < 5) {
      return {
        label: "عنده أساسيات كويسة",
        description: "كل معلومة إضافية هتخلي ردوده أدق وأقرب لطريقة شغلك.",
        tone: "border-primary/15 bg-primary/5",
      };
    }
    return {
      label: "متعلم كويس",
      description: "الموظف عنده معرفة كفاية يبدأ منها، وتقدر تزودها في أي وقت.",
      tone: "border-success/20 bg-success-soft/45",
    };
  }, [activeCount]);

  return (
    <div className="space-y-6">
      <section className={`rounded-2xl border p-5 shadow-sm sm:p-6 ${health.tone}`}>
        <div className="grid gap-5 md:grid-cols-[1fr_auto] md:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-card/90 px-3 py-1 text-[11px] font-bold text-primary shadow-sm">
                ذاكرة موظف الاستقبال
              </span>
              <span className="text-xs font-bold text-muted-foreground">
                {activeCount}
                {activeLimit != null ? ` من ${activeLimit}` : ""} معلومة نشطة
              </span>
            </div>
            <h2 className="mt-3 font-display text-2xl font-bold tracking-tight">{health.label}</h2>
            <p className="mt-2 max-w-2xl text-sm leading-7 text-muted-foreground">
              {health.description}
            </p>
          </div>

          <div className="grid min-w-44 grid-cols-2 gap-1.5 rounded-2xl border border-border bg-card p-1.5 shadow-sm">
            <button
              type="button"
              onClick={() => setMode("ai")}
              className={`min-h-11 rounded-xl px-3 py-2.5 text-xs font-semibold transition-[background-color,color,transform] duration-150 [transition-timing-function:var(--ease-out)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:active:scale-100 ${mode === "ai" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-surface"}`}
            >
              علّمه بالذكاء
            </button>
            <button
              type="button"
              onClick={() => setMode("manual")}
              className={`min-h-11 rounded-xl px-3 py-2.5 text-xs font-semibold transition-[background-color,color,transform] duration-150 [transition-timing-function:var(--ease-out)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:active:scale-100 ${mode === "manual" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-surface"}`}
            >
              إدارة المعرفة
            </button>
          </div>
        </div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        {categorySummary.map((item) => (
          <button
            key={item.category}
            type="button"
            onClick={() => setMode("manual")}
            className="rounded-2xl border border-border bg-card p-4 text-start shadow-sm transition-colors hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] font-bold text-muted-foreground">
                {item.label}
              </span>
              <span className={`grid h-7 min-w-7 place-items-center rounded-full px-2 text-xs font-bold ${
                item.count > 0
                  ? "bg-success-soft text-success"
                  : "bg-secondary text-muted-foreground"
              }`}>
                {item.count}
              </span>
            </div>
            <p className="mt-3 text-sm font-bold">
              {item.count > 0 ? "موجودة" : "لسه ناقصة"}
            </p>
          </button>
        ))}
      </section>

      {missingSuggestions.length > 0 && mode === "ai" ? (
        <section className="rounded-[24px] border border-dashed border-primary/20 bg-primary/5 p-4 sm:p-5">
          <div>
            <p className="text-xs font-bold text-primary">إيه اللي ممكن تعلمه بعد كده؟</p>
            <p className="mt-1 text-sm text-muted-foreground">
              دي أكتر معلومات هتخلي الردود أكمل وأدق.
            </p>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {missingSuggestions.map((suggestion) => (
              <div key={suggestion.title} className="rounded-2xl border border-border bg-card/90 p-4 shadow-sm">
                <p className="text-sm font-bold">{suggestion.title}</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {suggestion.description}
                </p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {mode === "ai" ? (
        <div className="rounded-[26px] border border-border bg-card p-4 shadow-sm sm:p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-border pb-5">
            <div>
              <p className="text-xs font-bold text-primary">الطريقة الأسهل</p>
              <h3 className="mt-1 text-lg font-bold">قول له اللي محتاج يعرفه</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                الصق أسعار، خدمات، سياسات أو أي كلام غير مرتب — وهو هينظمه قبل الحفظ.
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => setMode("manual")}>
              شوف كل المعلومات
            </Button>
          </div>
          <KnowledgeCopilot />
        </div>
      ) : (
        <div className="rounded-[26px] border border-border bg-card p-4 shadow-sm sm:p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-border pb-5">
            <div>
              <p className="text-xs font-bold text-primary">تحكم كامل</p>
              <h3 className="mt-1 text-lg font-bold">راجع وعدّل اللي الموظف عارفه</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                ابحث، عدّل، فعّل أو عطّل أي معلومة من مكان واحد.
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => setMode("ai")}>
              علّمه معلومة جديدة
            </Button>
          </div>
          <KnowledgeManager
            items={items}
            activeCount={activeCount}
            activeLimit={activeLimit}
          />
        </div>
      )}
    </div>
  );
}
