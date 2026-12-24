"use client";

import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import { EmptyState } from "@/components/ui/empty-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { KNOWLEDGE_CATEGORIES } from "@/constants/knowledge";
import {
  KNOWLEDGE_CATEGORY_OPTIONS,
  knowledgeCategoryLabel,
} from "@/lib/ui/labels";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import type { KnowledgeItem } from "@/types/domain";

/** validToUtc (Date from RSC or ISO string) -> yyyy-mm-dd for <input type="date">. */
function validToDateValue(item: KnowledgeItem | null): string {
  const value = item?.validToUtc;
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

/** Whole days until validity ends; null when permanent or unparseable. */
function daysLeft(item: KnowledgeItem): number | null {
  if (!item.validToUtc) return null;
  const date = item.validToUtc instanceof Date ? item.validToUtc : new Date(item.validToUtc);
  if (Number.isNaN(date.getTime())) return null;
  return Math.ceil((date.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

function isExpired(item: KnowledgeItem): boolean {
  if (!item.validToUtc) return false;
  const date =
    item.validToUtc instanceof Date
      ? item.validToUtc
      : new Date(item.validToUtc);
  return !Number.isNaN(date.getTime()) && date.getTime() < Date.now();
}

export function KnowledgeManager({
  items,
  activeCount,
  activeLimit,
}: {
  items: KnowledgeItem[];
  activeCount: number;
  activeLimit: number | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState<KnowledgeItem | null>(null);
  const [filter, setFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");

  const activeLabel = activeLimit == null
    ? `${activeCount} معلومة نشطة — بلا حد أقصى`
    : `${activeCount} من ${activeLimit} معلومة نشطة`;
  const nearQuota =
    activeLimit != null && activeCount >= Math.max(1, activeLimit - 1);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter !== "ALL" && item.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const hay = `${item.title} ${item.content} ${(item.aliases ?? []).join(" ")} ${knowledgeCategoryLabel(item.category)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, filter, categoryFilter]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
      const formEl = event.currentTarget;
      setPending(true);
      setError(null);
      setSuccess(null);
      const form = new FormData(formEl);
      const validToDate = String(form.get("validToDate") ?? "").trim();
      const payload = {
        category: String(form.get("category") ?? KNOWLEDGE_CATEGORIES.CUSTOM),
        title: String(form.get("title") ?? ""),
        content: String(form.get("content") ?? ""),
        // Picked day is the last valid day (inclusive bound, end of day UTC).
        validToUtc: validToDate ? `${validToDate}T23:59:59.999Z` : null,
        aliases: String(form.get("aliases") ?? "")
          .split(/[,،]/)
          .map((alias) => alias.trim())
          .filter(Boolean)
          .slice(0, 20),
      };

      try {
        const response = await fetch(
          editing
            ? `/api/knowledge/${editing.knowledgeItemId}`
            : "/api/knowledge",
          {
            method: editing ? "PATCH" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        if (!response.ok) {
          setError(
            mapUserFacingError(data, "تعذر حفظ المعلومة. حاول مرة أخرى."),
          );
          return;
        }
        setEditing(null);
        formEl.reset();
        setSuccess(editing ? "تم حفظ التعديل." : "تمت إضافة المعلومة.");
        router.refresh();
    } catch {
      setError("حدث خطأ في الاتصال. تحقق من الشبكة ثم أعد المحاولة.");
    } finally {
      setPending(false);
    }
  }

  async function setActive(item: KnowledgeItem, nextActive: boolean) {
    if (item.isActive && !nextActive) {
      const ok = window.confirm(
        "تعطيل المعلومة يعني الموظف مش هيستخدمها في ردوده الجاية، لكنها هتفضل محفوظة هنا وتقدر تفعّلها تاني. تكمل؟",
      );
      if (!ok) return;
    }

    setPending(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch(`/api/knowledge/${item.knowledgeItemId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };
      if (!response.ok) {
        setError(
          mapUserFacingError(
            data,
            nextActive
              ? "تعذر تفعيل المعلومة. قد تكون وصلت لحد خطتك."
              : "تعذر تعطيل المعلومة.",
          ),
        );
        return;
      }
      if (editing?.knowledgeItemId === item.knowledgeItemId) {
        setEditing({ ...editing, isActive: nextActive });
      }
      setSuccess(nextActive ? "تم تفعيل المعلومة." : "تم تعطيل المعلومة.");
      router.refresh();
    } catch {
      setError("حدث خطأ في الاتصال. تحقق من الشبكة ثم أعد المحاولة.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className={nearQuota ? "font-black text-warning" : "font-bold text-muted-foreground"}>
          {activeLabel}
        </p>
        {nearQuota && activeLimit != null ? (
          <Link
            href="/dashboard/billing"
            className="text-sm text-primary underline-offset-2 hover:underline"
          >
            عرض حدود الخطة
          </Link>
        ) : null}
      </div>

      <div className="flex flex-col gap-12 lg:grid lg:grid-cols-[1.15fr_0.85fr] lg:gap-14">
        <section className={(editing ? "order-first " : "order-2 ") + "lg:order-2 lg:sticky lg:top-6 lg:self-start rounded-[1.75rem] border border-border/50 bg-card/70 p-5 backdrop-blur-md sm:p-6"}>
          <div className="mb-5">
            <h2 className="text-xl font-black">
              {editing ? "تعديل معلومة" : "إضافة معلومة"}
            </h2>
            <p className="mt-1.5 text-[13px] leading-6 text-muted-foreground">
              المعلومات التي يعتمد عليها موظف الاستقبال في الرد على العملاء.
              المعلومات النشطة فقط هي ما يمكنه استخدامها.
            </p>
          </div>
          <div>
            <form
              className="space-y-4"
              onSubmit={save}
              key={editing?.knowledgeItemId ?? "new"}
            >
              {error ? (
                <Alert variant="error" aria-live="polite">
                  {error}
                </Alert>
              ) : null}
              {success ? (
                <Alert variant="success" aria-live="polite">
                  {success}
                </Alert>
              ) : null}
              <div>
                <Label htmlFor="category">التصنيف</Label>
                <Select
                  className="h-12 rounded-2xl border-border/50 bg-surface/60 px-4"
                  id="category"
                  name="category"
                  defaultValue={editing?.category ?? KNOWLEDGE_CATEGORIES.FAQ}
                >
                  {KNOWLEDGE_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="title">العنوان</Label>
                <Input
                  className="h-12 rounded-2xl border-border/50 bg-surface/60 px-4 font-bold"
                  id="title"
                  name="title"
                  required
                  maxLength={200}
                  defaultValue={editing?.title ?? ""}
                />
              </div>
              <div>
                <Label htmlFor="content">المحتوى</Label>
                <Textarea
                  className="rounded-2xl border-border/50 bg-surface/60 px-4 py-3 leading-7"
                  id="content"
                  name="content"
                  required
                  rows={5}
                  maxLength={4000}
                  defaultValue={editing?.content ?? ""}
                  placeholder="مثال: نعمل من السبت إلى الخميس 9 صباحاً – 9 مساءً."
                />
              </div>
              <div>
                <Label htmlFor="validToDate">
                  صالحة حتى (آخر يوم — اختياري)
                </Label>
                <Input
                  className="h-12 rounded-2xl border-border/50 bg-surface/60 px-4"
                  id="validToDate"
                  name="validToDate"
                  type="date"
                  defaultValue={validToDateValue(editing)}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  بعد هذا اليوم لن يستخدمها الموظف في الردود أبداً، وتبقى
                  محفوظة هنا للمراجعة. اتركها فارغة لمعلومة دائمة.
                </p>
              </div>
              <div>
                <Label htmlFor="aliases">
                  أسماء بديلة يبحث بها العميل (اختياري)
                </Label>
                <Input
                  className="h-12 rounded-2xl border-border/50 bg-surface/60 px-4"
                  id="aliases"
                  name="aliases"
                  maxLength={500}
                  defaultValue={(editing?.aliases ?? []).join("، ")}
                  placeholder="مثال: حلاقة، haircut، قص"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  افصل بينها بفاصلة — بالمصري أو الفرانكو كما يكتبها العملاء.
                </p>
              </div>
              <div className="flex gap-2">
                <Button type="submit" disabled={pending}>
                  {pending ? "جارٍ الحفظ..." : editing ? "حفظ التعديل" : "إضافة"}
                </Button>
                {editing ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setEditing(null)}
                  >
                    إلغاء
                  </Button>
                ) : null}
              </div>
            </form>
          </div>
        </section>

        <div className="order-1 min-w-0 lg:order-1">
          {items.length > 0 ? (
            <div className="space-y-3">
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="ابحث في اللي الموظف عارفه…"
                aria-label="بحث في المعرفة"
                className="h-14 rounded-full border-border/50 bg-card/70 px-6 text-base font-bold shadow-[0_16px_44px_rgb(0_0_0/0.22)] backdrop-blur-md"
              />
              <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setCategoryFilter("ALL")}
                  className={`min-h-9 shrink-0 rounded-full px-3.5 py-1.5 text-xs font-black transition ${
                    categoryFilter === "ALL"
                      ? "bg-primary text-primary-foreground shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]"
                      : "bg-surface text-muted-foreground hover:text-foreground"
                  }`}
                >
                  الكل {items.length}
                </button>
                {KNOWLEDGE_CATEGORY_OPTIONS.map((opt) => {
                  const count = categoryCounts.get(opt.value) ?? 0;
                  if (count === 0) return null;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setCategoryFilter(opt.value)}
                      className={`min-h-9 shrink-0 rounded-full px-3.5 py-1.5 text-xs font-black transition ${
                        categoryFilter === opt.value
                          ? "bg-primary text-primary-foreground shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]"
                          : "bg-surface text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {opt.label} {count}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {items.length === 0 ? (
            <EmptyState
              image="ownerTeachesEmployee"
              title="لسه مفيش معلومات محفوظة"
              description="ابدأ بمعلومة واحدة بسيطة، مثال: «مواعيدنا من السبت للخميس 9 صباحًا لـ 9 مساءً» أو سعر خدمة أساسية — والموظف هيعتمد عليها في ردوده."
            />
          ) : filtered.length === 0 ? (
            <p className="py-8 text-sm text-muted-foreground">لا نتائج مطابقة لبحثك.</p>
          ) : (
            filtered.map((item) => (
              <section key={item.knowledgeItemId} className={"relative border-b border-border/50 py-6 ps-5 last:border-b-0 " +
                "before:absolute before:inset-y-6 before:start-0 before:w-[3px] before:rounded-full " +
                (isExpired(item) || item.status === "SUPERSEDED"
                  ? "before:bg-warning"
                  : item.isActive
                    ? "before:bg-primary before:shadow-[0_0_14px_color-mix(in_srgb,var(--primary)_55%,transparent)]"
                    : "before:bg-border")}>
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-black leading-8">{item.title}</h2>
                      <p className="mt-0.5 text-xs font-black text-primary">
                        {knowledgeCategoryLabel(item.category)}
                      </p>
                    </div>
                    <Badge
                      variant={
                        isExpired(item) || item.status === "SUPERSEDED"
                          ? "warning"
                          : item.isActive
                            ? "info"
                            : "muted"
                      }
                    >
                      {item.status === "SUPERSEDED"
                        ? "مستبدَلة بنسخة أحدث"
                        : isExpired(item)
                          ? "منتهية الصلاحية"
                          : item.isActive
                            ? "نشط"
                            : "معطّل"}
                    </Badge>
                  </div>
                </div>
                <div className="mt-2.5 space-y-3">
                  {item.content.length > 280 ? (
                    <details className="group">
                      <summary className="cursor-pointer list-none text-sm leading-7 text-muted-foreground [&::-webkit-details-marker]:hidden">
                        <span className="line-clamp-4 group-open:line-clamp-none">{item.content}</span>
                        <span className="mt-1 block text-xs font-bold text-primary group-open:hidden">عرض المعلومة كاملة</span>
                        <span className="mt-1 hidden text-xs font-bold text-primary group-open:block">إخفاء</span>
                      </summary>
                    </details>
                  ) : (
                    <p className="text-sm leading-7 text-muted-foreground">{item.content}</p>
                  )}
                  {item.validToUtc ? (
                    <p className={"inline-flex flex-wrap items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-black " +
                      (isExpired(item)
                        ? "bg-warning-soft text-warning"
                        : (daysLeft(item) ?? 99) <= 14
                          ? "bg-warning-soft text-warning"
                          : "bg-surface text-muted-foreground")}>
                      {isExpired(item)
                        ? `انتهت صلاحيتها في ${validToDateValue(item)} — الموظف مش بيستخدمها`
                        : (daysLeft(item) ?? 99) <= 14
                          ? `تنتهي قريب: صالحة حتى ${validToDateValue(item)} (باقي ${daysLeft(item)} يوم)`
                          : `صالحة حتى ${validToDateValue(item)}`}
                    </p>
                  ) : (
                    <p className="inline-flex rounded-full bg-surface px-3.5 py-1.5 text-xs font-bold text-muted-foreground">معلومة دائمة — من غير تاريخ انتهاء</p>
                  )}
                  {(item.aliases?.length ?? 0) > 0 ? (
                    <p className="text-xs text-muted-foreground">أسماء بديلة: {item.aliases!.join("، ")}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setError(null);
                        setSuccess(null);
                        setEditing(item);
                      }}
                    >
                      تعديل
                    </Button>
                    {item.isActive ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-destructive/40 text-destructive hover:bg-destructive/10"
                        disabled={pending}
                        onClick={() => void setActive(item, false)}
                      >
                        تعطيل
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={pending}
                        onClick={() => void setActive(item, true)}
                      >
                        تفعيل
                      </Button>
                    )}
                  </div>
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
