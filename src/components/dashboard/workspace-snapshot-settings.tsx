"use client";

import { useRef, useState } from "react";

type Counts = {
  agents: number;
  knowledgeBases: number;
  knowledgeItems: number;
  locations: number;
  integrations: number;
  contacts: number;
  conversations: number;
  messages: number;
};

type Preview = {
  businessName: string;
  exportedAtUtc: string;
  counts: Counts;
  warnings: string[];
};

const COUNT_LABELS: [keyof Counts, string][] = [
  ["agents", "موظف ذكي"],
  ["knowledgeItems", "معلومة معرفة"],
  ["knowledgeBases", "قاعدة معرفة"],
  ["locations", "فرع/موقع"],
  ["integrations", "تكامل"],
  ["contacts", "جهة اتصال"],
  ["conversations", "محادثة"],
  ["messages", "رسالة"],
];

export function WorkspaceSnapshotSettings() {
  const [includeContacts, setIncludeContacts] = useState(false);
  const [includeConversations, setIncludeConversations] = useState(false);
  const [snapshot, setSnapshot] = useState<unknown>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [confirmReplace, setConfirmReplace] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const exportHref = `/api/workspace-snapshot/export${
    includeContacts || includeConversations
      ? `?include=${[
          includeContacts ? "contacts" : null,
          includeConversations ? "conversations" : null,
        ]
          .filter(Boolean)
          .join(",")}`
      : ""
  }`;

  async function onFile(file: File) {
    setError(null);
    setDone(null);
    setPreview(null);
    setSnapshot(null);
    setConfirmReplace("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setError("الملف ليس JSON صالحًا. اختر ملف نسخة مساحة عمل تم تنزيله من درڤو.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/workspace-snapshot/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", snapshot: parsed }),
      });
      const data = (await res.json().catch(() => null)) as
        | { preview?: Preview; error?: string }
        | null;
      if (!res.ok || !data?.preview) {
        throw new Error(data?.error ?? "تعذر فحص ملف النسخة.");
      }
      setSnapshot(parsed);
      setPreview(data.preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر فحص ملف النسخة.");
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!snapshot || busy) return;
    if (mode === "replace" && confirmReplace !== "استبدال") return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/workspace-snapshot/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply", mode, snapshot }),
      });
      const data = (await res.json().catch(() => null)) as
        | {
            result?: {
              skippedContactsConversations?: boolean;
              channelAiSettingApplied?: boolean;
            };
            error?: string;
          }
        | null;
      if (!res.ok || !data?.result) {
        throw new Error(data?.error ?? "تعذر استيراد النسخة. لم يتغير شيء.");
      }
      setDone(
        "تم استيراد النسخة بنجاح." +
          (data.result.skippedContactsConversations
            ? " جهات الاتصال/المحادثات تُخطيت لأنه لا يوجد رقم واتساب مربوط حاليًا."
            : "") +
          (data.result.channelAiSettingApplied
            ? ""
            : " إعدادات الرد التلقائي لم تُطبق (تحتاج رقمًا مربوطًا وموظفًا مطابقًا)."),
      );
      setPreview(null);
      setSnapshot(null);
      setConfirmReplace("");
      if (fileRef.current) fileRef.current.value = "";
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "تعذر استيراد النسخة. لم يتغير شيء، حاول مرة أخرى.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-[1.5rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl space-y-4">
      <div>
        <h2 className="font-display text-xl font-black">نسخة مساحة العمل (تنزيل / رفع JSON)</h2>
        <p className="mt-1 text-xs leading-6 text-muted-foreground">
          نزّل كل ما تعلّمه الموديل عن نشاطك في ملف JSON واحد: الموظفون
          الأذكياء وشخصياتهم وتعليماتهم، قاعدة المعرفة كاملة، بيانات النشاط
          والفروع، إعدادات الرد التلقائي والخصوصية والتصعيد والتكاملات غير
          السرية. تقدر ترفع نفس الملف بعد إعادة إنشاء مساحة العمل لاستعادة
          كل شيء. التوكنات وكلمات المرور وجلسة الواتساب لا تدخل النسخة أبدًا.
        </p>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-xs font-bold">
          <input
            type="checkbox"
            checked={includeContacts}
            onChange={(e) => setIncludeContacts(e.target.checked)}
          />
          تضمين جهات الاتصال
        </label>
        <label className="flex items-center gap-2 text-xs font-bold">
          <input
            type="checkbox"
            checked={includeConversations}
            onChange={(e) => setIncludeConversations(e.target.checked)}
          />
          تضمين المحادثات والرسائل
        </label>
        {(includeContacts || includeConversations) && (
          <p role="alert" className="rounded-2xl border border-warning/40 bg-warning-soft/40 p-4 text-xs leading-6 text-warning backdrop-blur">
            تحذير خصوصية: الملف سيحتوي بيانات عملاء حقيقيين (أسماء وأرقام
            ونصوص محادثات). احفظه في مكان آمن ولا تشاركه.
          </p>
        )}
        <a
          href={exportHref}
          className="inline-block min-h-11 rounded-full bg-primary px-5 py-3 text-xs font-bold text-primary-foreground shadow-[0_0_20px_color-mix(in_srgb,var(--primary)_30%,transparent)]"
        >
          تنزيل نسخة JSON
        </a>
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="text-xs font-black">رفع نسخة واستيرادها</h3>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void onFile(file);
          }}
          className="block w-full text-xs"
        />
        {busy && <p className="text-xs text-muted-foreground">جاري المعالجة…</p>}
        {error && (
          <p role="alert" className="text-xs font-bold text-destructive">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="text-xs font-bold text-success">
            {done}
          </p>
        )}

        {preview && (
          <div className="space-y-3 rounded-[1.5rem] border border-border/50 bg-card/45 p-5 backdrop-blur">
            <p className="text-xs font-bold">
              نسخة «{preview.businessName}» — تم تصديرها{" "}
              {new Date(preview.exportedAtUtc).toLocaleString("ar-EG-u-nu-latn")}
            </p>
            <div className="grid grid-cols-4 gap-2 text-center text-xs">
              {COUNT_LABELS.map(([key, label]) => (
                <div key={key} className="rounded-2xl border border-border/50 bg-surface/40 p-3 backdrop-blur">
                  <strong className="block text-base">
                    {preview.counts[key].toLocaleString("ar-EG-u-nu-latn")}
                  </strong>
                  {label}
                </div>
              ))}
            </div>
            {preview.warnings.map((w) => (
              <p key={w} className="text-xs leading-6 text-muted-foreground">
                {w}
              </p>
            ))}

            <div className="space-y-2">
              <label className="flex items-start gap-2 text-xs">
                <input
                  type="radio"
                  name="snapshot-mode"
                  checked={mode === "merge"}
                  onChange={() => setMode("merge")}
                />
                <span>
                  <strong>دمج:</strong> تحديث المطابق بالاسم/العنوان وإضافة
                  الجديد، من غير حذف أي شيء حالي.
                </span>
              </label>
              <label className="flex items-start gap-2 text-xs">
                <input
                  type="radio"
                  name="snapshot-mode"
                  checked={mode === "replace"}
                  onChange={() => setMode("replace")}
                />
                <span>
                  <strong>استبدال كامل:</strong> حذف بيانات التعلم الحالية
                  (موظفون، معرفة، فروع، تكاملات) ووضع محتوى النسخة مكانها.
                  جهات الاتصال والمحادثات تُدمج ولا تُحذف.
                </span>
              </label>
            </div>

            {mode === "replace" && (
              <label className="block text-xs font-bold text-destructive">
                اكتب «استبدال» للتأكيد — سيُحذف التعلم الحالي نهائيًا
                <input
                  value={confirmReplace}
                  onChange={(e) => setConfirmReplace(e.target.value)}
                  disabled={busy}
                  className="mt-2 block min-h-12 w-full rounded-2xl border border-destructive/40 bg-card/60 px-4 py-3 text-foreground backdrop-blur"
                />
              </label>
            )}

            <button
              type="button"
              disabled={
                busy || (mode === "replace" && confirmReplace !== "استبدال")
              }
              onClick={() => void apply()}
              className="min-h-11 rounded-full bg-primary px-5 py-3 text-xs font-bold text-primary-foreground shadow-[0_0_20px_color-mix(in_srgb,var(--primary)_30%,transparent)] disabled:opacity-50"
            >
              {busy ? "جاري الاستيراد…" : "تأكيد الاستيراد"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
