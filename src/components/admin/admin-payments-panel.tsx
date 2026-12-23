"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { BillingAdminActions } from "./billing-admin-actions";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { mapUserFacingError } from "@/lib/ui/user-errors";

type PaymentItem = {
  paymentRequestId: string;
  paymentReference: string;
  businessName: string;
  submitterEmail: string;
  submitterName: string;
  currentPlanName: string | null;
  requestedPlanName: string;
  liveRequestedPlanPrice: number | null;
  amount: number;
  currencyCode: string;
  payerName: string | null;
  transferReference: string | null;
  customerNote: string | null;
  status: string;
  submittedAtLabel: string;
  reviewNote: string | null;
};

function statusLabel(status: string): string {
  if (status === "PENDING") return "قيد المراجعة";
  if (status === "APPROVED") return "معتمد";
  if (status === "REJECTED") return "مرفوض";
  return status;
}

export function AdminPaymentsPanel({
  initialItems,
}: {
  initialItems: PaymentItem[];
}) {
  const router = useRouter();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [selected, setSelected] = useState<PaymentItem | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();

  async function act(action: "approve" | "reject") {
    if (!selected) return;
    if (action === "approve") {
      const ok = await confirm({
        title: "تأكيد اعتماد الدفع",
        message: `تأكيد اعتماد الدفع ${selected.paymentReference} بمبلغ ${selected.amount} ${selected.currencyCode}؟`,
        confirmLabel: "اعتماد الدفع",
      });
      if (!ok) return;
    }
    startBusy(async () => {
      setError(null);
      try {
        const res = await fetch(
          `/api/admin/payments/${selected.paymentRequestId}`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              action,
              reviewNote: reviewNote || null,
            }),
          },
        );
        const data = (await res.json()) as { error?: string };
        if (!res.ok) {
          throw new Error(mapUserFacingError(data, "تعذر تنفيذ الإجراء"));
        }
        setSelected(null);
        setReviewNote("");
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "تعذر تنفيذ الإجراء");
      }
    });
  }

  if (initialItems.length === 0) {
    return <p className="text-sm text-muted-foreground">لا توجد طلبات في هذا التصفية.</p>;
  }

  return (
    <div className="space-y-5">
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="min-w-full text-sm">
          <thead className="bg-card text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-start font-medium">المرجع</th>
              <th className="px-3 py-2 text-start font-medium">النشاط</th>
              <th className="px-3 py-2 text-start font-medium">العميل</th>
              <th className="px-3 py-2 text-start font-medium">من ← إلى</th>
              <th className="px-3 py-2 text-start font-medium">المبلغ</th>
              <th className="px-3 py-2 text-start font-medium">الحالة</th>
              <th className="px-3 py-2 text-start font-medium">التاريخ</th>
            </tr>
          </thead>
          <tbody>
            {initialItems.map((item) => (
              <tr
                key={item.paymentRequestId}
                className="cursor-pointer border-t border-border transition-colors hover:bg-surface/80 focus-visible:bg-primary/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                role="button"
                tabIndex={0}
                aria-label={"مراجعة طلب دفع " + item.paymentReference}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected(item);
                    setReviewNote("");
                  }
                }}
                onClick={() => {
                  setSelected(item);
                  setReviewNote("");
                }}
              >
                <td className="px-3 py-2 font-mono text-primary">
                  {item.paymentReference}
                </td>
                <td className="px-3 py-2">{item.businessName}</td>
                <td className="px-3 py-2">
                  <div>{item.submitterName}</div>
                  <div className="text-xs text-muted-foreground">
                    {item.submitterEmail}
                  </div>
                </td>
                <td className="px-3 py-2">
                  {(item.currentPlanName ?? "—") + " → " + item.requestedPlanName}
                </td>
                <td className="px-3 py-2">
                  {item.amount} {item.currencyCode}
                </td>
                <td className="px-3 py-2">{statusLabel(item.status)}</td>
                <td className="px-3 py-2">{item.submittedAtLabel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selected ? (
        <div role="dialog" aria-modal="true" aria-label="مراجعة طلب دفع" className="ui-backdrop-enter fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center sm:p-4">
          <div className="ui-modal-enter max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-border bg-card p-4 shadow-md sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">مراجعة الدفع</h3>
                <p className="mt-1 font-mono text-primary">
                  {selected.paymentReference}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
                إغلاق
              </Button>
            </div>
            <dl className="mt-4 grid gap-2 text-sm">
              <div>
                <dt className="text-muted-foreground">النشاط</dt>
                <dd>{selected.businessName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">صاحب الحساب</dt>
                <dd>
                  {selected.submitterName} ({selected.submitterEmail})
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">الخطة الحالية</dt>
                <dd>{selected.currentPlanName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">الخطة المطلوبة</dt>
                <dd>{selected.requestedPlanName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">المبلغ المتفق عليه (لقطة)</dt>
                <dd>
                  {selected.amount} {selected.currencyCode}
                </dd>
              </div>
              {selected.liveRequestedPlanPrice != null
              && Number(selected.liveRequestedPlanPrice) !== Number(selected.amount) ? (
                <div className="rounded-md border border-warning/60 bg-warning-soft p-2 text-warning">
                  تنبيه: سعر الخطة الحالي ({selected.liveRequestedPlanPrice}{" "}
                  {selected.currencyCode}) يختلف عن لقطة الطلب. الاعتماد يطبّق
                  المبلغ المثبت في الطلب.
                </div>
              ) : null}
              <div>
                <dt className="text-muted-foreground">اسم المحوّل</dt>
                <dd>{selected.payerName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">مرجع التحويل</dt>
                <dd>{selected.transferReference ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">ملاحظة العميل</dt>
                <dd>{selected.customerNote ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">وقت الإرسال</dt>
                <dd>{selected.submittedAtLabel}</dd>
              </div>
            </dl>

            <BillingAdminActions key={selected.paymentRequestId} paymentRequestId={selected.paymentRequestId} status={selected.status} onCompleted={() => setSelected(null)} />
            {selected.status === "PENDING" ? (
              <div className="mt-5 space-y-3">
                <p className="text-xs text-muted-foreground">
                  تحقق يدويًا من وصول التحويل لحساب InstaPay خارج DRVO قبل الاعتماد.
                </p>
                <label className="block text-sm">
                  سبب للعميل (اختياري عند الرفض)
                  <textarea
                    className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                    rows={3}
                    value={reviewNote}
                    onChange={(e) => setReviewNote(e.target.value)}
                    maxLength={1000}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => act("approve")}>
                    اعتماد الدفع
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => act("reject")}
                  >
                    رفض الدفع
                  </Button>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">
                الحالة: {statusLabel(selected.status)}
              </p>
            )}
          </div>
        </div>
      ) : null}
      {confirmDialog}
    </div>
  );
}
