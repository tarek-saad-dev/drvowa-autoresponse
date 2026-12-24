"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
const endpoint = "/api/channels/whatsapp/privacy/contacts";
export function SettingsPrivateContacts() {
  const [phones, setPhones] = useState<string[] | null>(null);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  useEffect(() => {
    let active = true;
    fetch(endpoint, { cache: "no-store" }).then(async res => {
      if (!active) return;
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (active) setPhones(data.phones);
    }).catch(() => { if (active) setError("تعذر تحميل إعدادات الخصوصية."); });
    return () => { active = false; };
  }, []);
  async function change(value: string, add: boolean) {
    setBusy(true); setError("");
    try {
      const res = await fetch(endpoint, { method: add ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: value }) });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setPhones(data.phones);
      window.dispatchEvent(new Event("drvo:privacy-updated"));
      if (add) setPhone("");
    } catch { setError("تعذر حفظ الاختيار. تأكد من الرقم وحاول مرة تانية."); }
    finally { setBusy(false); }
  }
  if (!phones && !error) return <section aria-busy="true" className="rounded-[1.5rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl text-sm text-muted-foreground">جاري تحميل الأرقام الشخصية…</section>;
  return (
    <section className="rounded-[1.75rem] border border-border/60 bg-card/50 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7 space-y-4" aria-label="خصوصية واتساب">
      <h2 className="font-display text-2xl font-black">أرقام مستثناة — تختفي ولا يترد عليها</h2>
      <p className="text-xs text-muted-foreground">استبعد أرقامًا من استقبال الرسائل الجديدة ومعالجتها بواسطة الموظف الذكي. الاستثناء يخفي محادثات الرقم من درڤو ولا يحذف محتواها المحفوظ أو رسائلها في واتساب. الأرقام التي لا يمكن تحديد هويتها قد يتم تجاهلها أيضًا.</p>
      {phones && <>
        <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void change(phone, true); }}>
          <span className="w-full text-xs font-bold">رقم مستثنى — محادثاته هتختفي من درڤو والموظف مش هيرد عليه</span>
          <input dir="ltr" type="tel" aria-label="رقم مستثنى دولي" placeholder="+201XXXXXXXXX" required value={phone} onChange={e => setPhone(e.target.value)} disabled={busy} className="min-h-12 min-w-0 flex-1 rounded-2xl border border-border/70 bg-card/60 px-4 py-3 text-base font-bold backdrop-blur transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25" />
          <Button type="submit" size="sm" disabled={busy || !phone.trim()}>استثناء الرقم</Button>
        </form>
        {phones.length === 0 && <p className="text-xs text-muted-foreground">لا توجد أرقام مستثناة.</p>}
        {phones.map(value => <div key={value} className="flex items-center justify-between border-t border-border py-2">
          <span dir="ltr" className="text-sm">+{value}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
            const ok = await confirm({
              title: "إلغاء استثناء الرقم",
              message: "إلغاء الاستثناء يسمح بمعالجة رسائل هذا الرقم من جديد.",
              confirmLabel: "إلغاء الاستثناء",
            });
            if (ok) void change(value, false);
          }}>إلغاء الاستثناء</Button>
        </div>)}
      </>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {confirmDialog}
    </section>
  );
}
