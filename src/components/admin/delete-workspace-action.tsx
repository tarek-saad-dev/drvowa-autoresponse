"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

type Preview = {
  name: string;
  slug: string;
  counts: Record<string, number>;
  channels: { maskedPhone: string | null; status: string; hasRuntimeSession: boolean }[];
  owners: { email: string; willBeDeleted: boolean; reason: string }[];
};

const COUNT_LABELS: Record<string, string> = {
  members: "أعضاء",
  conversations: "محادثات",
  messages: "رسائل",
  contacts: "جهات اتصال",
  knowledgeItems: "معلومات معرفة",
  agents: "موظفون AI",
  channels: "قنوات",
  subscriptions: "اشتراكات",
  paymentRequests: "طلبات دفع",
  invoices: "فواتير",
  integrations: "تكاملات",
  locations: "فروع",
  incidents: "حوادث",
  auditEvents: "سجلات تدقيق",
};

export function DeleteWorkspaceAction({
  businessId,
  businessName,
  slug,
}: {
  businessId: string;
  businessName: string;
  slug: string;
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmSlug, setConfirmSlug] = useState("");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");

  async function open() {
    setExpanded(!expanded);
    setMessage("");
    if (preview || busy) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/subscriptions/${businessId}/delete-workspace`);
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "تعذر تحميل معاينة الحذف");
      setPreview(data as Preview);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر تحميل معاينة الحذف");
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (busy || confirmSlug.trim() !== slug) return;
    setConfirming(false);
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/admin/subscriptions/${businessId}/delete-workspace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmSlug: confirmSlug.trim(), force }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "تعذر حذف المساحة");
      const failures = data?.runtime?.failures?.length ?? 0;
      setMessage(
        failures > 0
          ? `اتحذفت المساحة، لكن مسح جلسة الواتساب وبيانات اعتمادها لم يكتمل (${failures}) — راجع الـ runtime يدويًا`
          : "اتحذفت المساحة نهائيًا",
      );
      setExpanded(false);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر حذف المساحة");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 text-xs">
      <Button variant="outline" onClick={open}>
        حذف المساحة نهائيًا
      </Button>
      {expanded ? (
        <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive-soft/40 p-3">
          <p className="font-bold text-destructive">
            حذف دائم لكل بيانات «{businessName}» من قاعدة البيانات، ولا يمكن التراجع.
          </p>
          {busy && !preview ? <p>جارٍ تحميل المعاينة…</p> : null}
          {preview ? (
            <>
              <ul className="grid grid-cols-2 gap-1">
                {Object.entries(preview.counts).map(([key, value]) => (
                  <li key={key}>
                    {COUNT_LABELS[key] ?? key}: <span className="font-bold tabular-nums">{value}</span>
                  </li>
                ))}
              </ul>
              {preview.channels.map((channel, index) => (
                <p key={index}>
                  قناة واتساب {channel.maskedPhone ?? ""} — {channel.status}
                  {channel.hasRuntimeSession ? " — سيتم مسح جلستها وبيانات اعتمادها نهائيًا من الـ runtime أولًا" : ""}
                </p>
              ))}
              {preview.owners.map((owner) => (
                <p key={owner.email}>
                  المالك <span dir="ltr">{owner.email}</span>:{" "}
                  {owner.willBeDeleted ? "سيُحذف حسابه أيضًا" : `سيبقى حسابه (${owner.reason})`}
                </p>
              ))}
              <label className="block">
                اكتب رابط المساحة للتأكيد: <span dir="ltr" className="font-bold">{slug}</span>
                <input
                  value={confirmSlug}
                  onChange={(e) => { setConfirmSlug(e.target.value); setConfirming(false); }}
                  dir="ltr"
                  className="mt-1 min-h-10 w-full rounded-lg border border-input bg-card px-2"
                />
              </label>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
                <span>حذف قسري حتى لو لم يكتمل مسح جلسة الواتساب وبيانات اعتمادها من الـ runtime (قد تترك جلسة يتيمة)</span>
              </label>
              {confirming ? (
                <div className="space-y-2 rounded-lg border border-destructive/60 p-2">
                  <p className="font-bold text-destructive">
                    تأكيد أخير: حذف نهائي لا رجعة فيه لمساحة «{businessName}» وكل بياناتها؟
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy} onClick={apply}>
                      {busy ? "جارٍ الحذف" : "تأكيد الحذف النهائي"}
                    </Button>
                    <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
                      إلغاء
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  disabled={busy || confirmSlug.trim() !== slug}
                  onClick={() => setConfirming(true)}
                >
                  {busy ? "جارٍ الحذف" : "حذف نهائي"}
                </Button>
              )}
            </>
          ) : null}
        </div>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
