"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AGENT_AUTO_LANGUAGE, AGENT_FIXED_LANGUAGES, agentUsesCustomerLanguage } from "@/modules/agents/language-policy";
import { useRouter } from "next/navigation";

import { BrandImage } from "@/components/ui/brand-image";
import { AppIcon } from "@/components/ui/app-icon";
import { EmployeeKnowledgeChat } from "@/components/dashboard/employee-knowledge-chat";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import type { Agent } from "@/types/domain";

type ActiveSetting = {
  agentId: string;
  autoReplyEnabled: boolean;
} | null;
type Identity = "ai" | "natural";
type Draft = {
  name: string;
  identity: Identity;
  tone: string;
  dialect: string;
  instructions: string;
  language: string;
};
const PRESETS = [
  { id: "friendly", label: "ودود وبشوش", hint: "قريب من العميل", tone: "ودود وبسيط", dialect: "مصرية", example: "أهلًا بيك! نورتنا. تحب أساعدك في إيه؟" },
  { id: "professional", label: "رسمي واحترافي", hint: "مهني وواضح", tone: "رسمي وهادئ", dialect: "فصحى", example: "أهلًا بحضرتك، يسعدني مساعدتك. كيف يمكنني خدمتك؟" },
  { id: "short", label: "مختصر ومباشر", hint: "سريع وفي المفيد", tone: "مهني ومختصر", dialect: "بيضاء", example: "أهلًا بحضرتك. تحب تعرف إيه بالتحديد؟" },
  { id: "sales", label: "لبق في المبيعات", hint: "يسأل ويفهم الاحتياج", tone: "ودود ومقنع", dialect: "مصرية", example: "أهلًا بيك! قولي بتدور على إيه، وأنا هساعدك تختار الأنسب." },
] as const;

function draftFromAgent(agent?: Agent): Draft {
  return {
    name: agent?.name ?? "",
    identity: agent?.roleTitle === "مساعد ذكي" ? "ai" : "natural",
    tone: agent?.tone ?? PRESETS[0].tone,
    dialect: agent?.dialect ?? "مصرية",
    instructions: agent?.instructions ?? "",
    language: agent?.language ?? "ar",
  };
}


/** Flowing choice row: hierarchy from type + a neon marker, not identical boxes. */
function ChoiceRow({ active, onClick, title, hint }: {
  active: boolean;
  onClick: () => void;
  title: string;
  hint: string;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={"group flex w-full items-start gap-3.5 border-b border-border/50 py-4 text-start transition-colors focus-visible:outline-2 focus-visible:outline-ring " +
        (active ? "" : "hover:bg-surface/40")}>
      <span aria-hidden="true" className={"mt-1 grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 transition-all motion-reduce:transition-none " +
        (active
          ? "border-primary bg-primary text-primary-foreground shadow-[0_0_16px_color-mix(in_srgb,var(--primary)_45%,transparent)]"
          : "border-border text-transparent group-hover:border-muted-foreground")}>
        <AppIcon name="check" className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0">
        <span className={"block text-[15px] leading-6 " + (active ? "font-black text-foreground" : "font-bold text-foreground/85")}>{title}</span>
        <span className="mt-0.5 block text-[13px] leading-6 text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

export function EmployeeStudio({
  initialAgents,
  initialSetting,
  whatsappState,
  businessId,
  knowledgeCount,
  canManageCampaigns = false,
  initialTab = "personality",
}: {
  initialAgents: Agent[];
  initialSetting: ActiveSetting;
  whatsappState: string;
  businessId: string;
  knowledgeCount: number;
  canManageCampaigns?: boolean;
  initialTab?: "personality" | "knowledge";
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"personality" | "knowledge">(initialTab);
  const [agents, setAgents] = useState(initialAgents);
  const [setting, setSetting] = useState(initialSetting);
  const [selectedId, setSelectedId] = useState(initialSetting?.agentId ?? initialAgents[0]?.agentId ?? "");
  const [draft, setDraft] = useState<Draft>(() => draftFromAgent(
    initialAgents.find((agent) => agent.agentId === initialSetting?.agentId) ?? initialAgents[0],
  ));
  const [lastFixedLanguage, setLastFixedLanguage] = useState(() => {
    const current = initialAgents.find((agent) => agent.agentId === initialSetting?.agentId) ?? initialAgents[0];
    return current?.language && !agentUsesCustomerLanguage(current.language) ? current.language : "ar";
  });
  const [previewDemoLanguage, setPreviewDemoLanguage] = useState<"ar" | "en">("ar");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const chosen = agents.find((agent) => agent.agentId === selectedId);
  const selectedPreset = PRESETS.find((preset) =>
    preset.tone === draft.tone && preset.dialect === draft.dialect
  );
  const whatsappReady = whatsappState === "READY";
  const isCurrent = Boolean(chosen && setting?.agentId === chosen.agentId);
  const currentPreset = selectedPreset ?? PRESETS[0];
  const roleTitle = draft.identity === "ai" ? "مساعد ذكي" : "موظف استقبال";
  const multilingual = agentUsesCustomerLanguage(draft.language);
  const previewLanguage = multilingual ? previewDemoLanguage : draft.language.trim().toLowerCase().split("-")[0];
  const languagePreviews: Record<string, { customer: string; reply: string }> = {
    ar: { customer: "مساء الخير، ممكن أعرف تفاصيل خدماتكم؟", reply: currentPreset.example },
    en: { customer: "Hi, can you tell me about your services?", reply: "Hi! Of course. Which service would you like to know more about?" },
    fr: { customer: "Bonjour, quels services proposez-vous ?", reply: "Bonjour ! Je peux vous renseigner. Quel service vous intéresse ?" },
    es: { customer: "Hola, ¿qué servicios ofrecen?", reply: "¡Hola! Con gusto te ayudo. ¿Qué servicio te interesa?" },
    de: { customer: "Hallo, welche Dienstleistungen bieten Sie an?", reply: "Hallo! Gerne helfe ich Ihnen. Für welchen Service interessieren Sie sich?" },
  };
  const languagePreview = languagePreviews[previewLanguage] ?? { customer: "Hi, can you tell me about your services?", reply: "Hello! How can I help you today?" };

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function update(patch: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setDirty(true);
    setError(null);
    setSuccess(null);
  }

  function chooseProfile(agentId: string) {
    if (dirty && !window.confirm("عندك تعديلات لسه متحفظتش. تحب تسيبها؟")) return;
    const nextAgent = agents.find((a) => a.agentId === agentId);
    setSelectedId(agentId);
    setDraft(draftFromAgent(nextAgent));
    setLastFixedLanguage(nextAgent?.language && !agentUsesCustomerLanguage(nextAgent.language) ? nextAgent.language : "ar");
    setDirty(false);
    setError(null);
    setSuccess(null);
  }

  function createNew() {
    if (dirty && !window.confirm("التعديلات الحالية متحفظتش. تبدأ شخصية جديدة؟")) return;
    setSelectedId("");
    setDraft(draftFromAgent());
    setLastFixedLanguage("ar");
    setDirty(false);
    setSuccess(null);
    setError(null);
  }

  async function savePersonality() {
    if (!draft.name.trim()) {
      setError("اكتب اسم الموظف الأول.");
      return;
    }
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const path = chosen ? "/api/agents/" + chosen.agentId : "/api/agents";
      const response = await fetch(path, {
        method: chosen ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: draft.name.trim(),
          roleTitle,
          language: draft.language,
          dialect: draft.dialect,
          tone: draft.tone,
          instructions: draft.instructions || null,
          isActive: true,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        agent?: Agent;
        code?: string;
        error?: string;
      };
      if (!response.ok || !data.agent) {
        setError(mapUserFacingError(data, "تعذر حفظ الشخصية. حاول مرة تانية."));
        return;
      }
      const saved = data.agent;
      setAgents((previous) => {
        const exists = previous.some((a) => a.agentId === saved.agentId);
        return exists ? previous.map((a) => a.agentId === saved.agentId ? saved : a) : [...previous, saved];
      });
      setSelectedId(saved.agentId);
      setDirty(false);
      setSuccess(isCurrent ? "اتحفظت التعديلات وبدأ تطبيقها على الردود الجديدة." : "اتحفظت الشخصية. اضغط «استخدم الشخصية دي» عشان تخليها النشطة.");
      router.refresh();
    } catch {
      setError("في مشكلة في الاتصال، التعديلات متحفظتش.");
    } finally {
      setBusy(false);
    }
  }

  async function saveActiveAgent(agentId: string, nextEnabled: boolean) {
    const switching = setting != null && setting.agentId !== agentId;
    if (switching && !window.confirm("تبديل الشخصية النشطة هيغيّر أسلوب ردود الموظف على العملاء من الرسائل الجاية. المحادثات القديمة مش هتتغير. تكمل؟")) return;
    if (!switching && setting?.autoReplyEnabled && !nextEnabled
      && !window.confirm("إيقاف الرد التلقائي يعني الموظف مش هيرد على رسائل العملاء الجاية لحد ما تشغّله تاني. تكمل؟")) return;
    if (dirty) {
      setError("احفظ تعديلات الشخصية الأول، وبعدها فعّلها.");
      return;
    }
    if (nextEnabled && !whatsappReady) {
      setError("واتساب مش متصل حاليًا. لازم الاتصال يرجع قبل تشغيل الرد التلقائي أو تغيير الشخصية النشطة أثناء تشغيله.");
      return;
    }
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/channels/whatsapp/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentId,
          autoReplyEnabled: nextEnabled,
          humanTakeoverResumePolicy: "AFTER_30_MIN",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        setting?: { agentId: string; autoReplyEnabled: boolean };
        code?: string;
        error?: string;
      };
      if (!response.ok || !data.setting) {
        setError(mapUserFacingError(data, "تعذر تحديث الموظف النشط."));
        return;
      }
      setSetting({ agentId: data.setting.agentId, autoReplyEnabled: data.setting.autoReplyEnabled });
      setSuccess(nextEnabled
        ? "تم تفعيل الشخصية والرد التلقائي في الإعدادات. التشغيل الفعلي يعتمد على حالة واتساب والـ Worker."
        : "تم حفظ الشخصية النشطة والرد التلقائي متوقف.");
      router.refresh();
    } catch {
      setError("تعذر الاتصال بالسيرفر. التغيير لم يُفعّل.");
    } finally {
      setBusy(false);
    }
  }

  const employeeName = draft.name.trim() || chosen?.name || "موظفك";
  const autoReplyOn = Boolean(chosen && isCurrent && setting?.autoReplyEnabled);
  const heroTitle = autoReplyOn && whatsappReady
    ? `${employeeName} بيرد على عملائك دلوقتي`
    : chosen && isCurrent && whatsappReady
      ? `${employeeName} جاهز… بس الرد متوقف`
      : !whatsappReady
        ? "موظفك مستني واتساب يرجع"
        : "موظفك الذكي على واتساب";

  return (
    <div className="flex h-full min-h-0 min-w-0 w-full flex-col gap-3 overflow-hidden sm:gap-4" dir="rtl">
      {/* Cinematic scene: the robot employee is the hero, not a thumbnail. */}
      <header className="drvo-scene shrink-0 rounded-[1.75rem] shadow-[0_24px_70px_rgb(0_0_0/0.45)]">
        <BrandImage scene name="employeeAtWork" imgClassName="object-[30%_30%]" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-brand-ink via-brand-ink/72 to-transparent" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-brand-ink/92 via-transparent to-brand-ink/35" />
        <div aria-hidden="true" className="absolute -top-24 start-1/3 h-56 w-56 rounded-full bg-brand-signal/18 blur-3xl" />

        <div className="relative z-10 flex min-h-[252px] flex-col justify-between gap-5 px-5 py-5 sm:min-h-[308px] sm:px-8 sm:py-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {whatsappReady ? (
              <span className="inline-flex items-center gap-2 drvo-live-pill px-4 py-2 text-[13px] font-black">
                <span aria-hidden="true" className={"h-2.5 w-2.5 rounded-full bg-brand-signal " + (autoReplyOn ? "shadow-[0_0_14px_var(--brand-signal)]" : "opacity-50")} />
                واتساب متصل{autoReplyOn ? " · الرد شغال" : " · الرد متوقف"}
              </span>
            ) : (
              <Link href="/dashboard/whatsapp"
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-warning/50 bg-warning-soft/20 px-4 text-sm font-black text-white backdrop-blur-md hover:bg-warning-soft/30">
                واتساب مش متصل — راجع الاتصال
                <AppIcon name="arrow-left" className="h-4 w-4" />
              </Link>
            )}
            <p className="drvo-eyebrow !text-brand-signal">موظفك على واتساب</p>
          </div>

          <div className="max-w-2xl">
            <h1 className="drvo-hero-headline">{heroTitle}</h1>
            <p className="mt-2.5 max-w-xl text-sm leading-7 text-white/78 sm:text-[15px]">
              {employeeName} يعرف {knowledgeCount.toLocaleString("en-US")} معلومة عن شغلك، وبيتكلم بأسلوب «{currentPreset.label}».
              اضبط شخصيته وعلّمه من هنا — المعاينة لشكل الرد فقط، مش اختبار حي على واتساب.
            </p>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            <dl className="flex items-end gap-7 sm:gap-10">
              <div>
                <dd className="drvo-data text-4xl font-black leading-none text-brand-signal sm:text-5xl">{knowledgeCount.toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">معلومة يعرفها</dt>
              </div>
              <div>
                <dd className="drvo-data text-4xl font-black leading-none sm:text-5xl">{agents.length.toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">شخصية محفوظة</dt>
              </div>
            </dl>

            {/* The one control that matters, unmissable on the scene itself. */}
            <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-3xl drvo-glass px-4 py-3">
              {chosen && isCurrent && setting ? (
                <>
                  <div className="min-w-0">
                    <p className="text-sm font-black">الرد التلقائي {setting.autoReplyEnabled ? "شغال" : "متوقف"}</p>
                    <p className="text-[11px] leading-5 text-white/65">
                      {setting.autoReplyEnabled ? "الموظف بيرد على الرسائل الجاية بنفسه." : "الرسائل الجاية هتستنى ردك أنت."}
                    </p>
                  </div>
                  <button type="button" role="switch" aria-checked={setting.autoReplyEnabled}
                    aria-label={setting.autoReplyEnabled ? "إيقاف الرد التلقائي" : "تشغيل الرد التلقائي"}
                    disabled={busy || dirty}
                    title={dirty ? "احفظ تعديلاتك الأول قبل تغيير حالة الرد" : undefined}
                    onClick={() => void saveActiveAgent(chosen.agentId, !setting.autoReplyEnabled)}
                    className={"relative h-11 w-[4.75rem] shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-signal disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none " +
                      (setting.autoReplyEnabled ? "bg-brand-signal shadow-[0_0_24px_rgb(123_243_106/0.45)]" : "bg-white/22 hover:bg-white/30")}>
                    <span aria-hidden="true" className={"absolute top-1 h-9 w-9 rounded-full bg-white shadow transition-all motion-reduce:transition-none " +
                      (setting.autoReplyEnabled ? "end-1" : "start-1")} />
                    <span className="sr-only">{setting.autoReplyEnabled ? "إيقاف الرد التلقائي" : "تشغيل الرد التلقائي"}</span>
                  </button>
                </>
              ) : chosen ? (
                <>
                  <p className="text-sm font-black">الشخصية دي مش مستخدمة حاليًا</p>
                  <Button type="button" size="sm" disabled={busy || dirty}
                    onClick={() => void saveActiveAgent(chosen.agentId, Boolean(setting?.autoReplyEnabled))}>
                    استخدم الشخصية دي
                  </Button>
                </>
              ) : (
                <p className="text-sm font-bold text-white/80">ابدأ بتجهيز شخصية جديدة ثم احفظها.</p>
              )}
            </div>
          </div>
        </div>
      </header>

      <div role="tablist" aria-label="إدارة الموظف الذكي"
        className="flex w-fit max-w-full shrink-0 items-center gap-1 overflow-x-auto rounded-full border border-border/50 bg-surface/70 p-1 backdrop-blur-md">
        <button type="button" role="tab" aria-selected={tab === "personality"} aria-controls="studio-personality"
          onClick={() => setTab("personality")}
          className={"shrink-0 whitespace-nowrap rounded-full px-3.5 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring sm:px-5 sm:text-[15px] " +
            (tab === "personality" ? "bg-primary font-black text-primary-foreground shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]" : "font-semibold text-muted-foreground hover:text-foreground")}>
          شخصية الموظف
        </button>
        <button type="button" role="tab" aria-selected={tab === "knowledge"} aria-controls="studio-knowledge"
          onClick={() => setTab("knowledge")}
          className={"shrink-0 whitespace-nowrap rounded-full px-3.5 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring sm:px-5 sm:text-[15px] " +
            (tab === "knowledge" ? "bg-primary font-black text-primary-foreground shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]" : "font-semibold text-muted-foreground hover:text-foreground")}>
          معلومات الموظف
        </button>
        {canManageCampaigns ? (
          <button type="button" role="tab" disabled aria-disabled="true" aria-selected={false}
            aria-label="حملات واتساب - قريبًا" title="قريبًا"
            className="flex min-h-10 shrink-0 cursor-not-allowed items-center gap-1.5 px-2 py-1.5 text-[13px] font-semibold text-muted-foreground/70 sm:gap-2 sm:px-3 sm:text-sm">
            <span>حملات واتساب</span>
            <span className="hidden rounded-full bg-surface px-2 py-0.5 text-[10px] font-bold text-muted-foreground sm:inline">قريبًا</span>
          </button>
        ) : null}
      </div>

      <section role="tabpanel" id="studio-personality" aria-label="شخصية الموظف" hidden={tab !== "personality"}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto pb-4 [&[hidden]]:hidden lg:overflow-hidden">
        <div className="shrink-0">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <label htmlFor="studio-saved-profile" className="shrink-0 text-sm font-black">الشخصيات المحفوظة</label>
            <select id="studio-saved-profile" value={selectedId} disabled={busy}
              onChange={(e) => chooseProfile(e.target.value)}
              className="min-h-12 min-w-0 w-full rounded-full border border-border/50 bg-surface/70 px-4 text-sm font-bold text-foreground backdrop-blur-md sm:max-w-xs">
              {!selectedId ? <option value="">شخصية جديدة</option> : null}
              {agents.map((agent) => (
                <option key={agent.agentId} value={agent.agentId}>
                  {agent.name}{setting?.agentId === agent.agentId ? " — النشطة" : ""}
                </option>
              ))}
              {!agents.length ? <option value="">مفيش شخصيات محفوظة</option> : null}
            </select>
            <Button type="button" variant="outline" className="shrink-0" onClick={createNew} disabled={busy}>
              + شخصية جديدة
            </Button>
          </div>
        </div>

        <div className="flex min-w-0 shrink-0 flex-col gap-4 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(320px,390px)] lg:items-stretch lg:gap-8">
          <div className="flex min-w-0 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-10 py-2 pe-1 sm:pe-4 lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-gutter:stable]">
              <div className="grid gap-8 2xl:grid-cols-[minmax(0,1fr)_minmax(250px,320px)]">
                <div>
                  <h2 className="text-xl font-black">هيقدّم نفسه إزاي؟</h2>
                  <p className="mt-1 text-[13px] text-muted-foreground">اختار الطريقة اللي هيعرّف بيها نفسه للعملاء.</p>
                  <div className="mt-2">
                    <ChoiceRow active={draft.identity === "ai"} onClick={() => update({ identity: "ai" })}
                      title="مساعد ذكاء اصطناعي" hint="يعرّف نفسه كمساعد ذكي." />
                    <ChoiceRow active={draft.identity === "natural"} onClick={() => update({ identity: "natural" })}
                      title="أسلوب بشري طبيعي" hint="يتكلم كموظف استقبال، ويكون واضح لو اتسأل عن طبيعته." />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="studio-agent-name">اسم الموظف</Label>
                  <Input id="studio-agent-name" value={draft.name} maxLength={80}
                    onChange={(e) => update({ name: e.target.value })} placeholder="مثال: سارة"
                    className="h-14 rounded-2xl border-border/50 bg-surface/60 px-5 text-lg font-black" />
                  <p className="text-xs leading-6 text-muted-foreground">الاسم ده اللي هيظهر في معاينة الرد.</p>
                </div>
              </div>

              <div>
                <h2 className="text-xl font-black">اختار شخصيته</h2>
                <p className="mt-1 text-[13px] text-muted-foreground">الأسلوب اللي هيتكلم بيه مع عملاءك.</p>
                <div className="mt-2 grid gap-x-10 sm:grid-cols-2">
                  {PRESETS.map((preset) => (
                    <ChoiceRow key={preset.id} active={selectedPreset?.id === preset.id}
                      onClick={() => update({ tone: preset.tone, dialect: preset.dialect })}
                      title={preset.label} hint={preset.hint} />
                  ))}
                </div>
                {!selectedPreset ? <p className="mt-2 text-xs text-muted-foreground">أسلوب مخصص محفوظ للشخصية الحالية.</p> : null}
              </div>

              <section aria-label="طريقة الرد حسب اللغة">
                <h2 className="text-xl font-black">لغة رد الموظف</h2>
                <p className="mt-1 text-[13px] leading-6 text-muted-foreground">اختار إذا كان الموظف يرد بلغة كل عميل، أو يلتزم بلغة واحدة.</p>
                <div className="mt-2 grid gap-x-10 sm:grid-cols-2">
                  <ChoiceRow active={multilingual}
                    onClick={() => {
                      if (!multilingual) setLastFixedLanguage(draft.language);
                      update({ language: AGENT_AUTO_LANGUAGE });
                    }}
                    title="متعدد اللغات" hint="يرد بلغة العميل، ويغيّر اللغة لو العميل غيّرها." />
                  <ChoiceRow active={!multilingual}
                    onClick={() => update({ language: lastFixedLanguage || "ar" })}
                    title="لغة واحدة" hint="يلتزم باللغة اللي هتحددها حتى لو العميل كتب بلغة تانية." />
                </div>
                {!multilingual ? (
                  <div className="mt-4 max-w-sm">
                    <Label htmlFor="studio-language">اللغة الثابتة للردود</Label>
                    <select id="studio-language" value={draft.language}
                      onChange={(e) => {
                        setLastFixedLanguage(e.target.value);
                        update({ language: e.target.value });
                      }}
                      className="mt-1 h-12 w-full rounded-2xl border border-border/50 bg-surface/60 px-4 text-sm font-bold">
                      {!AGENT_FIXED_LANGUAGES.some(option => option.code === draft.language) ? (
                        <option value={draft.language}>{draft.language} (محفوظة سابقًا)</option>
                      ) : null}
                      {AGENT_FIXED_LANGUAGES.map(option => (
                        <option key={option.code} value={option.code}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <p className="mt-2 text-xs leading-6 text-muted-foreground">اللهجة المختارة بتتطبق على الردود العربية فقط.</p>
                )}
              </section>

              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between border-t border-border/60 pt-6 text-sm font-bold [&::-webkit-details-marker]:hidden">
                  تخصيص إضافي لطريقة الكلام (اختياري)
                  <AppIcon name="chevron" className="h-4 w-4 rotate-90 text-muted-foreground transition-transform group-open:-rotate-90" />
                </summary>
                <div className="mt-4 grid gap-4 xl:grid-cols-2">
                  <div>
                    <Label htmlFor="studio-dialect">اللهجة (للردود بالعربية)</Label>
                    <Input id="studio-dialect" maxLength={64} value={draft.dialect}
                      onChange={(e) => update({ dialect: e.target.value })}
                      className="h-12 rounded-2xl border-border/50 bg-surface/60 px-4" />
                    <p className="mt-1 text-xs text-muted-foreground">اللهجة بتتطبق لما الموظف يرد بالعربي فقط.</p>
                  </div>
                  <div>
                    <Label htmlFor="studio-instructions">تعليمات إضافية</Label>
                    <Textarea id="studio-instructions" rows={3} maxLength={2000}
                      value={draft.instructions} onChange={(e) => update({ instructions: e.target.value })}
                      placeholder="مثال: خلي الردود مختصرة واسأل سؤال واحد في كل مرة."
                      className="rounded-2xl border-border/50 bg-surface/60 px-4 py-3" />
                  </div>
                </div>
              </details>
            </div>

            <div className="shrink-0 border-t border-border/60 bg-background/80 py-4 pe-1 backdrop-blur-md sm:pe-4">
              {error ? <div className="mb-2"><Alert variant="error">{error}</Alert></div> : null}
              {success ? <div className="mb-2"><Alert variant="success">{success}</Alert></div> : null}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p id="studio-save-reason" className={"text-xs font-semibold " + (dirty ? "text-warning" : "text-muted-foreground")}>
                  {busy
                    ? "جاري الحفظ…"
                    : !draft.name.trim()
                      ? "اكتب اسم الشخصية عشان تقدر تحفظ."
                      : dirty
                        ? "عندك تغييرات لسه متحفظتش — الحفظ هيطبقها على الردود الجاية."
                        : chosen
                          ? "مفيش تغييرات جديدة للحفظ."
                          : "التعديلات بتتطبق بعد الحفظ."}
                </p>
                <Button type="button" size="lg" disabled={busy || !draft.name.trim() || (!dirty && Boolean(chosen))}
                  aria-describedby="studio-save-reason"
                  onClick={() => void savePersonality()}>
                  {busy ? "جاري الحفظ..." : chosen ? "حفظ التغييرات" : "حفظ الشخصية الجديدة"}
                </Button>
              </div>
            </div>
          </div>

          <aside aria-label="معاينة رد الموظف"
            className="min-w-0 self-start overflow-hidden rounded-[1.75rem] border border-border/50 bg-card/70 backdrop-blur-md lg:max-h-full lg:overflow-y-auto">
            <div className="relative">
              <BrandImage name="employeeNightShift" className="aspect-[16/8] w-full rounded-none"
                imgClassName="object-[center_30%]" />
              <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-brand-ink/85 via-transparent to-transparent" />
              <p className="absolute bottom-3 start-5 text-sm font-black text-white">شوفه بيرد إزاي</p>
            </div>
            <div className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="drvo-section-title">معاينة المحادثة</h2>
                  <p className="mt-1 text-xs text-muted-foreground">شوف شكل رد الموظف أثناء تعديل شخصيته.</p>
                </div>
                <span className="shrink-0 rounded-full bg-warning-soft px-2.5 py-1 text-[11px] font-bold text-warning">معاينة شكل فقط — مش اختبار حي</span>
              </div>
              <div className="mt-5">
                {multilingual ? (
                  <div className="mb-4 flex items-center gap-1.5">
                    <span className="me-auto text-xs font-bold text-muted-foreground">لغة المثال</span>
                    <button type="button" aria-pressed={previewDemoLanguage === "ar"}
                      onClick={() => setPreviewDemoLanguage("ar")}
                      className={"rounded-full px-3.5 py-1.5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-ring " +
                        (previewDemoLanguage === "ar" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                      عربي
                    </button>
                    <button type="button" aria-pressed={previewDemoLanguage === "en"}
                      onClick={() => setPreviewDemoLanguage("en")}
                      className={"rounded-full px-3.5 py-1.5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-ring " +
                        (previewDemoLanguage === "en" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                      English
                    </button>
                  </div>
                ) : null}
                <div className="flex justify-end">
                  <p dir="auto" className="max-w-[90%] rounded-3xl rounded-te-md bg-surface px-4 py-3 text-sm leading-6 [overflow-wrap:anywhere]">{languagePreview.customer}</p>
                </div>
                <div className="mt-3 flex justify-start">
                  <div className="max-w-[93%] rounded-3xl rounded-ts-md border-s-[3px] border-primary bg-primary/12 px-4 py-3 shadow-[0_10px_36px_color-mix(in_srgb,var(--primary)_14%,transparent)]">
                    <p className="mb-1 text-xs font-black text-primary">{draft.name || "موظفك"} • {roleTitle}</p>
                    <p dir="auto" className="text-sm leading-7 [overflow-wrap:anywhere]">{languagePreview.reply}</p>
                  </div>
                </div>
              </div>
              <div className="mt-6 grid grid-cols-2 gap-4 border-t border-border/60 pt-5">
                <div>
                  <p className="text-xs text-muted-foreground">أسلوب الرد</p>
                  <p className="mt-1 text-sm font-bold">{selectedPreset?.label ?? "أسلوب مخصص"}</p>
                </div>
                <div className="border-s border-border/60 ps-4">
                  <p className="text-xs text-muted-foreground">لغة الرد</p>
                  <p className="mt-1 text-sm font-bold">
                    {multilingual ? "حسب لغة العميل" : (AGENT_FIXED_LANGUAGES.find(item => item.code === draft.language)?.label ?? draft.language)}
                  </p>
                </div>
              </div>
              <p className="mt-3 text-xs leading-6 text-muted-foreground">
                ده مثال توضيحي للأسلوب، مش رد مولّد من الـ AI. تقدر تغيّر لغة المثال من فوق من غير ما تغيّر إعدادات الموظف.
              </p>
            </div>
          </aside>
        </div>
      </section>

      <div role="tabpanel" id="studio-knowledge" aria-label="معلومات الموظف" hidden={tab !== "knowledge"}
        className="flex min-h-0 min-w-0 flex-1 flex-col [&[hidden]]:hidden">
        <EmployeeKnowledgeChat businessId={businessId} initialCount={knowledgeCount} />
      </div>
    </div>
  );
}
