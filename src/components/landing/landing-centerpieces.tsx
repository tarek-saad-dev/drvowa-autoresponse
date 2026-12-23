"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import bot3dImg from "./assets/drvo-3d-bot.webp";
import stickman3dImg from "./assets/drvo-3d-stickman.webp";
import s from "./landing.module.css";

const HERO_MODES = [
  { id: "chat", label: "يردّ بطريقتك" },
  { id: "knowledge", label: "يتعلّم شغلك" },
  { id: "handoff", label: "يرجع لك وقت اللزوم" },
] as const;

type HeroModeId = (typeof HERO_MODES)[number]["id"];

export function HeroCenterpiece() {
  const [mode, setMode] = useState<HeroModeId>("chat");
  const [autoPlay, setAutoPlay] = useState(true);

  useEffect(() => {
    if (!autoPlay) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const timer = window.setInterval(() => {
      setMode((current) => {
        const idx = HERO_MODES.findIndex((item) => item.id === current);
        return HERO_MODES[(idx + 1) % HERO_MODES.length]!.id;
      });
    }, 4800);
    return () => window.clearInterval(timer);
  }, [autoPlay]);

  function selectMode(next: HeroModeId) {
    setAutoPlay(false);
    setMode(next);
  }

  return (
    <figure
      className={s.centerStage}
      aria-label="عرض تفاعلي في منتصف الشاشة: تعليم المساعد، الرد على واتساب، والتدخل البشري"
    >
      <div className={s.stageTabs} role="tablist" aria-label="مراحل عمل المساعد">
        {HERO_MODES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={mode === item.id}
            onClick={() => selectMode(item.id)}
            className={mode === item.id ? s.stageTabActive : s.stageTab}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className={s.stageFrame}>
        <div className={s.stageTopbar}>
          <span className={s.stageStatus}>
            <i aria-hidden="true" />
            {mode === "chat"
              ? "واتساب · رد مباشر من معلوماتك"
              : mode === "knowledge"
                ? "قاعدة المعرفة · جاهزة للرد"
                : "تنبيه تدخّل بشري · بانتظار قرارك"}
          </span>
          <small>عرض تفاعلي</small>
        </div>

        <div key={mode} className={s.stageCanvas}>
          {mode === "chat" ? (
            <div className={s.stageChat}>
              <div className={s.stageMsgIn} style={{ animationDelay: "0ms" }}>
                مساء الخير، بتقفلوا الساعة كام؟
                <small>10:24 م</small>
              </div>
              <div className={s.stageMsgOut} style={{ animationDelay: "120ms" }}>
                أهلًا بيك! مواعيدنا من ١٠ الصبح لـ١٠ بالليل يوميًا.
                <small>10:24 م · ✓✓</small>
              </div>
              <div className={s.stageMsgIn} style={{ animationDelay: "240ms" }}>
                طب فيه خصم لو طلبت كمية؟
                <small>10:25 م</small>
              </div>
              <div className={s.stageMsgOut} style={{ animationDelay: "360ms" }}>
                هحوّل طلبك للمسؤول حالًا عشان يراجع معاك السعر المناسب.
                <small>10:25 م · ✓✓</small>
              </div>
              <div className={s.chatInput}>
                <span>الرد من معلوماتك. والقرار ليك.</span>
                <b aria-hidden="true">↗</b>
              </div>
            </div>
          ) : null}

          {mode === "knowledge" ? (
            <div className={s.stageKnowledge}>
              <div className={s.stageRuleRow} style={{ animationDelay: "0ms" }}>
                <strong>المواعيد</strong>
                <p>يوميًا من ١٠ صباحًا حتى ١٠ مساءً في جميع الفروع.</p>
                <span>مفعّل</span>
              </div>
              <div className={s.stageRuleRow} style={{ animationDelay: "90ms" }}>
                <strong>الاستبدال والاسترجاع</strong>
                <p>خلال ١٤ يوم من تاريخ الشراء بالفاتورة الأصلية.</p>
                <span>مفعّل</span>
              </div>
              <div className={s.stageRuleRow} style={{ animationDelay: "180ms" }}>
                <strong>قاعدة التصعيد</strong>
                <p>لو العميل طلب خصم خاص أو سعر جملة ← تحويل فوري للمسؤول.</p>
                <span>تحويل</span>
              </div>
            </div>
          ) : null}

          {mode === "handoff" ? (
            <div className={s.stageHandoff}>
              <div className={s.stageAlertBox} style={{ animationDelay: "0ms" }}>
                <div>
                  <strong>محادثة محتاجة تدخّلك</strong>
                  <p>عميل بيسأل عن خصم خاص لطلب كمية كبيرة</p>
                </div>
                <span className={s.stageAlertBadge}>موقوف مؤقتًا</span>
              </div>
              <div className={s.stageHandoffMeta} style={{ animationDelay: "110ms" }}>
                <div>
                  <small>السبب المسجّل</small>
                  <b>طلب تسعير خارج القائمة القياسية</b>
                </div>
                <div>
                  <small>حالة المساعد</small>
                  <b>متوقف في هذه المحادثة لحين ردّك</b>
                </div>
              </div>
              <div className={s.stageHandoffAction} style={{ animationDelay: "200ms" }}>
                <span>يوصلك تنبيه على واتساب المسؤول مع رابط المحادثة المباشر.</span>
                <span className={s.stageActionPill}>فتح المحادثة</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <figcaption className={s.stageCaption}>
        اضغط على أي مرحلة فوق لتشوف إزاي DRVO يتعامل مع رسالة العميل خطوة بخطوة.
      </figcaption>
    </figure>
  );
}

const WORKFLOW_STEPS = [
  {
    id: "teach",
    num: "01",
    title: "عرّفه على شغلك",
    badge: "يحفظ تفاصيل نشاطك",
    summary: "ضيف خدماتك وأسعارك ومواعيدك وسياساتك عشان يرد بدقة من سياق شغلك.",
    example: "مواعيدنا من ١٠ صباحًا لـ١٠ مساءً. الاستبدال خلال ١٤ يوم بالفاتورة.",
    items: [
      { label: "الخدمات والأسعار", state: "محفوظة" },
      { label: "مواعيد العمل والفروع", state: "محفوظة" },
      { label: "سياسة الاستبدال والشحن", state: "محفوظة" },
    ],
  },
  {
    id: "tone",
    num: "02",
    title: "خلّي له أسلوبك",
    badge: "يضبط لهجتك وحدود الرد",
    summary: "حدّد نبرة الكلام وتعليمات الرد، وإمتى يحتاج يرجع لفريقك فورًا.",
    example: "اتكلم بالمصري وباختصار. لو العميل طلب خصم خاص، حوّل المحادثة للموظف.",
    items: [
      { label: "اللهجة والأسلوب", state: "مصري ودود" },
      { label: "حدود الرد", state: "معلوماتك فقط" },
      { label: "قاعدة التحويل", state: "الخصومات ← المسؤول" },
    ],
  },
  {
    id: "connect",
    num: "03",
    title: "اربط واتساب وتابع",
    badge: "يرد على عملائك ٢٤/٧",
    summary: "اربط حساب واتساب بسهولة وتابع كل المحادثات من مكان واحد.",
    example: "محادثات العملاء في مكان واحد. تقدر توقف ردود المساعد وتكمّل بنفسك.",
    items: [
      { label: "ربط واتساب", state: "QR أو رقم الهاتف" },
      { label: "صندوق المحادثات", state: "متابعة فورية" },
      { label: "إيقاف المساعد", state: "بضغطة واحدة" },
    ],
  },
] as const;

export function StepsCenterpiece() {
  const [activeIndex, setActiveIndex] = useState(0);
  const current = WORKFLOW_STEPS[activeIndex] ?? WORKFLOW_STEPS[0]!;
  const step0 = WORKFLOW_STEPS[0]!;
  const step1 = WORKFLOW_STEPS[1]!;
  const step2 = WORKFLOW_STEPS[2]!;

  return (
    <div className={s.orbitGrid} role="region" aria-label="خطوات إعداد المساعد الذكي حول مجسم البوت">
      <div className={s.orbitSide}>
        {[step0, step1].map((step, idx) => {
          const active = activeIndex === idx;
          return (
            <button
              key={step.id}
              type="button"
              onClick={() => setActiveIndex(idx)}
              aria-pressed={active}
              className={active ? s.orbitCardActive : s.orbitCard}
            >
              <div className={s.orbitCardHead}>
                <span className={s.orbitNum}>{step.num}</span>
                <h3>{step.title}</h3>
              </div>
              <p>{step.summary}</p>
            </button>
          );
        })}
      </div>

      <div className={s.orbitCenter}>
        <div aria-hidden="true" className={s.orbitRings} />
        <div className={s.orbitFigureWrap}>
          <Image
            src={bot3dImg}
            alt="مساعد DRVO الذكي ثلاثي الأبعاد"
            width={420}
            height={420}
            unoptimized
            className={s.orbitBotImage}
            sizes="(max-width: 768px) 280px, 380px"
          />
        </div>
        <div key={current.id} className={s.orbitStatusBadge}>
          <span className={s.stageLiveDot} aria-hidden="true" />
          <span>{current.num} · {current.badge}</span>
        </div>
      </div>

      <div className={s.orbitSide}>
        <button
          type="button"
          onClick={() => setActiveIndex(2)}
          aria-pressed={activeIndex === 2}
          className={activeIndex === 2 ? s.orbitCardActive : s.orbitCard}
        >
          <div className={s.orbitCardHead}>
            <span className={s.orbitNum}>{step2.num}</span>
            <h3>{step2.title}</h3>
          </div>
          <p>{step2.summary}</p>
        </button>

        <div key={current.id} className={s.orbitLiveBox}>
          <div className={s.orbitLiveHead}>
            <small>معاينة الخطوة {current.num}</small>
            <b>{current.title}</b>
          </div>
          <div className={s.orbitLiveRows}>
            {current.items.map((item) => (
              <div key={item.label} className={s.orbitLiveRow}>
                <span>{item.label}</span>
                <b>{item.state}</b>
              </div>
            ))}
          </div>
          <p className={s.orbitLiveQuote}>«{current.example}»</p>
        </div>
      </div>
    </div>
  );
}

export function ControlCenterpiece() {
  const [ownerMode, setOwnerMode] = useState(false);

  return (
    <div className={s.controlOrbitGrid}>
      <div className={s.orbitSide}>
        <div className={s.controlPillar}>
          <span className={s.orbitNum}>01</span>
          <div>
            <strong>المعرفة من عندك</strong>
            <p>خدماتك وأسعارك وسياساتك هي المرجع الوحيد لكل رد.</p>
          </div>
        </div>
        <div className={s.controlPillar}>
          <span className={s.orbitNum}>02</span>
          <div>
            <strong>صلاحيات واضحة</strong>
            <p>أنت تحدّد متى يردّ المساعد ومتى يحوّل المحادثة لك فورًا.</p>
          </div>
        </div>
        <div className={s.controlPillar}>
          <span className={s.orbitNum}>03</span>
          <div>
            <strong>متابعة فورية</strong>
            <p>تنبيه مباشر على رقم المسؤول مع رابط المحادثة داخل DRVO.</p>
          </div>
        </div>
      </div>

      <div className={s.orbitCenter}>
        <div aria-hidden="true" className={s.orbitRings} />
        <div className={s.orbitFigureWrap}>
          <Image
            src={stickman3dImg}
            alt="التحكم البشري الكامل في محادثات DRVO"
            width={420}
            height={420}
            unoptimized
            className={s.orbitStickmanImage}
            sizes="(max-width: 768px) 280px, 370px"
          />
        </div>
        <button
          type="button"
          onClick={() => setOwnerMode((v) => !v)}
          aria-pressed={ownerMode}
          className={ownerMode ? s.orbitDialOwner : s.orbitDialAi}
        >
          <span className={s.controlDot} data-owner={ownerMode} aria-hidden="true" />
          <span>{ownerMode ? "رجّعها للمساعد الذكي" : "تولّي المحادثة بنفسك"}</span>
        </button>
      </div>

      <div className={s.controlLiveCard}>
        <div className={s.controlLiveHeader}>
          <span className={s.controlDot} data-owner={ownerMode} aria-hidden="true" />
          <strong>
            {ownerMode ? "إنت متولّي المحادثة دلوقتي" : "المساعد الذكي يرد تلقائيًا"}
          </strong>
        </div>

        <div key={ownerMode ? "owner" : "ai"} className={s.controlThread}>
          <div className={s.stageMsgIn}>
            لو طلبت ٢٠ قطعة للفرع التاني، التوصيل هيكون مجاني؟
            <small>عميل · الآن</small>
          </div>

          {ownerMode ? (
            <div className={s.controlOwnerReply}>
              <strong>ردّك المباشر كمسؤول</strong>
              <p>أهلًا بيك يا فندم، لـ٢٠ قطعة التوصيل مجاني بالكامل وهنجهّز الطلب النهاردة.</p>
              <small>تم إيقاف المساعد الذكي تلقائيًا في هذه المحادثة</small>
            </div>
          ) : (
            <div className={s.stageMsgOut}>
              هحوّل سؤالك للمسؤول عشان يأكد معاك عرض التوصيل للكميات الكبيرة.
              <small>تم إرسال تنبيه للمسؤول · رابط المحادثة جاهز</small>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
