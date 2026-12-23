"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { formatCrmDate, readApiJson } from "@/components/dashboard/crm/labels";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import {
  CUSTOMER_FACT_TYPES,
  CUSTOMER_FACT_TYPE_LABELS,
  type CustomerFactType,
} from "@/modules/ai/customer-facts";

type FactView = {
  id: string;
  contactId: string;
  factType: CustomerFactType;
  value: string;
  source: "CONVERSATION" | "OWNER_EDIT" | "SYSTEM";
  confidence: number;
  validFromUtc: string;
  validToUtc: string | null;
};

const SOURCE_LABELS: Record<FactView["source"], string> = {
  CONVERSATION: "من المحادثات",
  OWNER_EDIT: "مؤكدة منك",
  SYSTEM: "من النظام",
};

/**
 * Minimal owner surface for M4 customer fact memory: view active facts
 * (with source + confidence), add/edit/delete, and explicit forget.
 * Degrades to an unavailable note when the API cannot serve facts yet
 * (e.g. before migration 120 is applied) instead of breaking the profile.
 */
export function CustomerFactsPanel({ customerId }: { customerId: string }) {
  const [facts, setFacts] = useState<FactView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newType, setNewType] = useState<CustomerFactType>("PREFERRED_BRANCH");
  const [newValue, setNewValue] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/crm/customers/${customerId}/facts`, {
        cache: "no-store",
      });
      const data = await readApiJson<{ facts?: FactView[] }>(response);
      if (!response.ok || !data.facts) {
        throw new Error(mapUserFacingError(data, "تعذر تحميل ذاكرة العميل."));
      }
      setFacts(data.facts);
      setError(null);
    } catch (err) {
      setFacts(null);
      setError(err instanceof Error ? err.message : "تعذر تحميل ذاكرة العميل.");
    }
  }, [customerId]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/crm/customers/${customerId}/facts`, { cache: "no-store" })
      .then(async (response) => {
        const data = await readApiJson<{ facts?: FactView[] }>(response);
        if (cancelled) return;
        if (!response.ok || !data.facts) {
          throw new Error(mapUserFacingError(data, "تعذر تحميل ذاكرة العميل."));
        }
        setFacts(data.facts);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFacts(null);
        setError(err instanceof Error ? err.message : "تعذر تحميل ذاكرة العميل.");
      });
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  async function mutate(
    action: () => Promise<Response>,
    successMessage: string,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await action();
      const data = await readApiJson<{ facts?: FactView[] }>(response);
      if (!response.ok) {
        throw new Error(mapUserFacingError(data, "تعذر تنفيذ العملية."));
      }
      if (data.facts) setFacts(data.facts);
      else await load();
      setNotice(successMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تنفيذ العملية.");
    } finally {
      setBusy(false);
    }
  }

  async function addFact(event: FormEvent) {
    event.preventDefault();
    if (!newValue.trim()) return;
    await mutate(
      () =>
        fetch(`/api/crm/customers/${customerId}/facts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ factType: newType, value: newValue.trim() }),
        }),
      "تم حفظ الحقيقة في ذاكرة العميل.",
    );
    setNewValue("");
  }

  async function saveEdit(factId: string) {
    if (!editingValue.trim()) return;
    await mutate(
      () =>
        fetch(`/api/crm/customers/${customerId}/facts/${factId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: editingValue.trim() }),
        }),
      "تم تحديث الحقيقة (القديمة محفوظة في السجل).",
    );
    setEditingId(null);
  }

  async function deleteFact(factId: string) {
    if (!window.confirm("حذف هذه الحقيقة نهائيًا من ذاكرة العميل؟")) return;
    await mutate(
      () =>
        fetch(`/api/crm/customers/${customerId}/facts/${factId}`, {
          method: "DELETE",
        }),
      "تم حذف الحقيقة.",
    );
  }

  async function forgetAll() {
    if (
      !window.confirm(
        "نسيان ذاكرة هذا العميل بالكامل؟ سيتم حذف الحقائق وملخصات المحادثات نهائيًا ولا يمكن التراجع.",
      )
    ) {
      return;
    }
    await mutate(
      () =>
        fetch(`/api/crm/customers/${customerId}/facts`, { method: "DELETE" }),
      "تم نسيان ذاكرة العميل بالكامل.",
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-black">ذاكرة العميل</CardTitle>
        <p className="text-xs leading-6 text-muted-foreground">
          حقائق تعلّمها الموظف الذكي عن هذا العميل من محادثاته السابقة
          (فرع/حلاق/خدمة مفضلة، أسلوب تواصل، شكاوى محلولة، وعود قائمة).
          تُستخدم للتخصيص فقط ولا تخوّل منح خصم أو تأكيد حجز. يمكنك
          تصحيحها أو حذفها أو نسيانها بالكامل في أي وقت.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        {notice ? <Alert variant="success">{notice}</Alert> : null}

        {facts === null && !error ? (
          <p className="text-sm text-muted-foreground">جارٍ تحميل الذاكرة…</p>
        ) : null}
        {facts !== null && facts.length === 0 ? (
          <EmptyState
            title="لا توجد حقائق محفوظة بعد"
            description="ستظهر هنا تفضيلات العميل كما يذكرها في محادثاته، أو أضف حقيقة بنفسك أسفل."
          />
        ) : null}

        {facts?.map((fact) => (
          <div
            key={fact.id}
            className="rounded-xl border border-border bg-surface/40 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-sm">
                {CUSTOMER_FACT_TYPE_LABELS[fact.factType]}
              </strong>
              <div className="flex items-center gap-1">
                <Badge variant="info">{SOURCE_LABELS[fact.source]}</Badge>
                <Badge variant="muted">
                  ثقة {Math.round(fact.confidence * 100).toLocaleString("ar-EG")}٪
                </Badge>
                <span className="text-xs text-muted-foreground">
                  منذ {formatCrmDate(fact.validFromUtc)}
                </span>
              </div>
            </div>
            {editingId === fact.id ? (
              <div className="mt-2 flex gap-2">
                <Input
                  value={editingValue}
                  maxLength={200}
                  onChange={(event) => setEditingValue(event.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !editingValue.trim()}
                  onClick={() => void saveEdit(fact.id)}
                >
                  حفظ
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setEditingId(null)}
                >
                  إلغاء
                </Button>
              </div>
            ) : (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">{fact.value}</p>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setEditingId(fact.id);
                      setEditingValue(fact.value);
                    }}
                  >
                    تحرير
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() => void deleteFact(fact.id)}
                  >
                    حذف
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}

        <form
          onSubmit={addFact}
          className="space-y-2 rounded-xl border border-border bg-surface/40 p-3"
        >
          <Label>إضافة حقيقة يدويًا</Label>
          <div className="grid gap-2 sm:grid-cols-[180px_1fr_auto]">
            <Select
              value={newType}
              onChange={(event) =>
                setNewType(event.target.value as CustomerFactType)
              }
            >
              {CUSTOMER_FACT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {CUSTOMER_FACT_TYPE_LABELS[type]}
                </option>
              ))}
            </Select>
            <Input
              value={newValue}
              maxLength={200}
              placeholder="مثلاً: حي السلام"
              onChange={(event) => setNewValue(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || !newValue.trim()}>
              إضافة
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            لا تُحفظ بيانات حساسة (صحية/مالية/دينية/سياسية) أو أرقام بطاقات
            أو كلمات مرور أو أكواد.
          </p>
        </form>

        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => void forgetAll()}
          >
            نسيان ذاكرة العميل بالكامل
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
