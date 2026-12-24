import { redirect } from "next/navigation";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { listBillingDocuments } from "@/modules/billing/documents";

export default async function DocumentsPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");
  const documents = await listBillingDocuments(businessId);
  const labels: Record<string, string> = { OPEN: "غير مدفوعة", PAID: "مدفوعة", WAIVED: "معفاة بالكامل", VOID: "ملغاة" };
  return <main className="mx-auto w-full max-w-4xl space-y-5 pb-12">
    <header className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] px-6 py-9 text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)] sm:px-9"><div aria-hidden="true" className="absolute -top-24 start-1/3 h-64 w-64 rounded-full bg-[var(--brand-signal)]/10 blur-3xl" /><p className="relative inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />مستنداتك</p><h1 className="relative mt-4 font-display text-4xl font-black leading-[1.18] sm:text-5xl">الفواتير والإيصالات</h1></header>
    <p className="text-muted-foreground">يمكنك طباعة الصفحة أو حفظها PDF من قائمة المتصفح. الفاتورة طلب سداد، والإيصال إثبات اعتماد الدفع.</p>
    {!documents.length ? <p className="rounded-[1.75rem] border border-border/60 bg-card/50 p-8 text-center text-muted-foreground backdrop-blur-xl">لا توجد مستندات صادرة حتى الآن.</p> : null}
    {documents.map(d => <article key={d.InvoiceID} className="space-y-3 break-inside-avoid rounded-[1.75rem] border border-border/60 bg-card/50 p-6 text-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7">
      <h2 className="font-display text-3xl font-black">فاتورة INV-{d.InvoiceNumber}</h2>
      <p>{d.PlanDisplayName} — {d.BillingInterval === "ANNUAL" ? "سنوي" : "شهري"} — {labels[d.Status] ?? d.Status}</p>
      <p>تاريخ الإصدار: {new Date(d.IssuedAtUtc).toLocaleDateString("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo" })}</p>
      <dl className="grid grid-cols-2 gap-2"><dt>قبل الخصم</dt><dd>{Number(d.SubtotalMinor) / 100} {d.CurrencyCode}</dd><dt>الخصم</dt><dd>{Number(d.DiscountMinor) / 100} {d.CurrencyCode}</dd><dt>الإجمالي</dt><dd className="drvo-data text-2xl font-black text-primary">{Number(d.TotalMinor) / 100} {d.CurrencyCode}</dd></dl>
      {d.ReceiptNumber ? <div className="border-t border-border pt-3"><h3 className="font-bold">إيصال RCT-{d.ReceiptNumber}</h3><p>تم اعتماد دفع {Number(d.TotalMinor) / 100} {d.CurrencyCode} مقابل الفاتورة INV-{d.InvoiceNumber}.</p></div> : null}
      {d.RefundState ? <p className="border-t border-border pt-3">الاسترداد: {{ PENDING: "قيد التنفيذ", SUCCEEDED: "تم رد المبلغ", FAILED: "فشل التحويل" }[d.RefundState] ?? d.RefundState} — {Number(d.RefundAmountMinor) / 100} {d.CurrencyCode}. يظل الإيصال الأصلي محفوظًا في السجل.</p> : null}
    </article>)}
  </main>;
}
