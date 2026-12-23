import Link from "next/link";
import { Suspense } from "react";
import { BrandLogo } from "@/components/brand/brand-logo";
import {
  ControlCenterpiece,
  StepsCenterpiece,
} from "./landing-centerpieces";
import { LandingMotion } from "./landing-motion";
import { LandingPricing } from "./pricing";
import s from "./landing.module.css";

const faqs = [
  [
    "أقدر أجرّبه قبل ما أشترك؟",
    "أيوه. ابدأ بإنشاء حساب على الخطة المجانية وجرّب إعداد المساعد. حدود الاستخدام لكل باقة موضّحة في قسم الأسعار، وتقدر تراجعها داخل حسابك.",
  ],
  [
    "المساعد هيعرف معلومات شغلي منين؟",
    "من المعلومات اللي بتضيفها له: الخدمات والأسعار والمواعيد والسياسات والأسئلة المتكررة. كل ما كانت معلوماتك واضحة ومحدّثة، ساعدته يرد بشكل أنسب.",
  ],
  [
    "ولو العميل محتاج يتكلم مع حد؟",
    "تقدر تتدخل وتكمّل المحادثة بنفسك. ومع إعداد تنبيهات التدخل البشري، توصلك الحالات اللي محتاجة متابعة على رقم المسؤول اللي تحدده.",
  ],
  [
    "هل ممكن يجاوب غلط؟",
    "الذكاء الاصطناعي ممكن يخطئ. راجع معلومات المساعد وجرّب ردوده وحدّد الحالات اللي لازم يرجع لك فيها، خصوصًا الأسعار الاستثنائية والوعود والحجوزات.",
  ],
  [
    "هل بيؤكد حجوزات أو ينفّذ طلبات لوحده؟",
    "تنفيذ إجراء فعلي بيحتاج تكامل مفعّل وصلاحيات مناسبة. مجرد الرد في المحادثة مش معناه إن الحجز أو الطلب اتسجل؛ التأكيد لازم يعتمد على نتيجة النظام المتصل.",
  ],
  [
    "إيه الفرق بين الردود والرسائل في الباقة؟",
    "ردود الذكاء الاصطناعي هي الردود اللي المساعد بيولّدها. ورسائل واتساب الصادرة هي الرسائل اللي بتتبعت من حسابك. كل عدّاد له حد منفصل حسب الباقة.",
  ],
];

function TrialLink({
  secondary = false,
  children = "ابدأ تجربة مجانية",
}: {
  secondary?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <Link className={secondary ? s.secondary : s.primary} href="/signup">
      {children}
      <span aria-hidden="true">←</span>
    </Link>
  );
}

function HeroScene() {
  return (
    <figure
      className={s.scene}
      aria-label="مثال توضيحي: تعليم المساعد ثم الرد على العميل ثم تنبيه المسؤول"
    >
      <div className={s.sceneTop}>
        <span>
          <i /> مساعدك في قلب المحادثة
        </span>
        <small>مثال توضيحي</small>
      </div>
      <div className={s.sceneCards}>
        <article className={`${s.glassCard} ${s.knowledgeCard}`}>
          <span className={s.cardNumber}>01</span>
          <span className={s.cardIcon} aria-hidden="true">
            ▤
          </span>
          <h3>يتعلّم شغلك</h3>
          <p>المعلومة تبدأ منك.</p>
          <div className={s.knowledgeNote}>
            دي خدماتنا، أسعارنا، ومواعيدنا.
            <br />
            ولو العميل طلب خصم، ارجع لي.
          </div>
          <div className={s.saved}>
            <span>✓</span> معلومات واضحة.
            <br /> ردود من سياق نشاطك.
          </div>
          <div className={s.miniTags}>
            <span>الأسعار</span>
            <span>المواعيد</span>
            <span>السياسات</span>
          </div>
        </article>
        <article className={`${s.glassCard} ${s.chatCard}`}>
          <span className={s.cardNumber}>02</span>
          <div className={s.chatHeader}>
            <span className={s.avatar}>D</span>
            <div>
              <h3>يردّ بطريقتك</h3>
              <p>مساعد نشاطك · واتساب</p>
            </div>
            <i />
          </div>
          <div className={s.chatBody}>
            <div className={s.incoming}>
              مساء الخير، بتقفلوا الساعة كام؟<small>10:24 م</small>
            </div>
            <div className={s.outgoing}>
              أهلًا بيك! مواعيدنا من ١٠ الصبح لـ١٠ بالليل.
              <small>10:24 م · ✓✓</small>
            </div>
            <div className={s.incoming}>
              طب فيه خصم لو طلبت كمية؟<small>10:25 م</small>
            </div>
            <div className={s.outgoing}>
              هحوّل طلبك للمسؤول عشان يراجع معاك السعر المناسب.
              <small>10:25 م · ✓✓</small>
            </div>
          </div>
          <div className={s.chatInput}>
            <span>الرد من معلوماتك. والقرار ليك.</span>
            <b aria-hidden="true">↗</b>
          </div>
        </article>
        <article className={`${s.glassCard} ${s.alertCard}`}>
          <span className={s.cardNumber}>03</span>
          <span className={`${s.cardIcon} ${s.alertIcon}`} aria-hidden="true">
            !
          </span>
          <h3>ويرجع لك وقت اللزوم</h3>
          <p>اللي محتاجك، يوصلك.</p>
          <div className={s.alertNote}>
            <b>محادثة محتاجة تدخّلك</b>
            <span>طلب سعر خاص لكمية كبيرة</span>
          </div>
          <div className={s.customer}>
            <span className={s.avatar}>ع</span>
            <div>
              <b>عميل بانتظار المتابعة</b>
              <small>سبب التصعيد واضح قدامك</small>
            </div>
          </div>
          <div className={s.mockButton}>
            متابعة المحادثة <span>←</span>
          </div>
        </article>
      </div>
      <figcaption>علّمه مرة، وحدّث معلوماته كل ما شغلك يتغيّر.</figcaption>
    </figure>
  );
}

export function MarketingPage() {
  return (
    <LandingMotion>
      <a className={s.skip} href="#main">
        انتقل للمحتوى
      </a>
      <header className={s.header}>
        <div className={s.headerInner}>
          <Link href="/" aria-label="DRVO AutoRespond الرئيسية">
            <BrandLogo surface="dark" priority className={s.logo} />
          </Link>
          <nav className={s.desktopNav} aria-label="التنقل الرئيسي">
            <a href="#how-it-works">طريقة الاستخدام</a>
            <a href="#control">إنت المتحكّم</a>
            <a href="#pricing">الأسعار</a>
            <a href="#faq">الأسئلة الشائعة</a>
          </nav>
          <div className={s.headerActions}>
            <Link className={s.login} href="/login">
              تسجيل الدخول
            </Link>
            <TrialLink />
            <details className={s.mobileMenu}>
              <summary aria-label="فتح قائمة التنقل">☰</summary>
              <nav aria-label="تنقل الموبايل">
                <a href="#how-it-works">طريقة الاستخدام</a>
                <a href="#control">إنت المتحكّم</a>
                <a href="#pricing">الأسعار</a>
                <a href="#faq">الأسئلة الشائعة</a>
                <Link href="/login">تسجيل الدخول</Link>
              </nav>
            </details>
          </div>
        </div>
      </header>
      <main id="main">
        <section className={s.draftingSection}>
          <div aria-hidden="true" className="drvo-drafting-grid" />
          <div className={`${s.container} ${s.hero} ${s.draftingContent}`}>
            <div className={s.heroCopy}>
              <span className={s.pill}>
                <i /> مساعد واتساب يعرف شغلك
              </span>
              <h1>
                عميلك بيسأل.
                <br />
                <span>خليك حاضر،</span>
                <br />
                حتى وإنت مشغول.
              </h1>
              <p>
                مش لازم تفضل ماسك الموبايل عشان تتابع كل رسالة. علّم DRVO تفاصيل
                نشاطك، يردّ على عملائك بطريقتك، ويرجع لك لما المحادثة تحتاج
                تدخّلك.
              </p>
              <div className={s.actions}>
                <TrialLink />
                <a className={s.textLink} href="#how-it-works">
                  شوف بيشتغل إزاي <span aria-hidden="true">↙</span>
                </a>
              </div>
              <div className={s.heroBenefits}>
                <span>✓ يبدأ بخطة مجانية</span>
                <span>✓ معلوماتك وأسلوبك</span>
                <span>✓ التدخّل في إيدك</span>
              </div>
            </div>
            <HeroScene />
          </div>
        </section>

        <div className={s.promiseStrip}>
          <div className={s.container}>
            <p>
              رسائل أكتر.
              <br />
              <strong>ضغط أقل عليك.</strong>
            </p>
            <span>
              الأسئلة المتكررة
              <br />
              <b>المساعد يردّ عليها</b>
            </span>
            <span>
              تفاصيل نشاطك
              <br />
              <b>في سياق المحادثة</b>
            </span>
            <span>
              الحالات الخاصة
              <br />
              <b>ترجع لقرارك</b>
            </span>
          </div>
        </div>

        <section id="how-it-works" className={s.draftingSection}>
          <div aria-hidden="true" className="drvo-drafting-grid" />
          <div aria-hidden="true" className={s.sectionRings} />
          <div className={`${s.container} ${s.section} ${s.draftingContent}`}>
            <div className={s.centerHeading}>
              <h2>
                تبدأ إزاي؟ <span>٣ خطوات واضحة.</span>
              </h2>
              <p>
                انقل معرفة شغلك لمساعدك، حدّد أسلوبه وحدوده، واربط واتساب في دقائق.
              </p>
            </div>
            <StepsCenterpiece />
            <div className={s.centeredCtaRow}>
              <TrialLink />
            </div>
          </div>
        </section>

        <section id="control" className={`${s.controlSection} ${s.draftingSection}`}>
          <div aria-hidden="true" className="drvo-drafting-grid" />
          <div aria-hidden="true" className={s.sectionRings} />
          <div className={`${s.container} ${s.draftingContent}`}>
            <div className={s.centerHeading}>
              <h2>
                شغلك ماشي. <span>والقرار لسه في إيدك.</span>
              </h2>
              <p>
                جرّب تبديل التحكم بنفسك — المساعد يرد على الأسئلة المتكررة، ويسلّمك
                المحادثة أول ما تحتاج قرارك.
              </p>
            </div>
            <ControlCenterpiece />
          </div>
        </section>

        <section id="pricing" className={`${s.container} ${s.section}`}>
          <div className={s.centerHeading}>
            <h2>
              جرّبه مجانًا. <span>وكبّر مع احتياجك.</span>
            </h2>
            <p>قارن السعر وحدود الاستخدام، واختار الباقة المناسبة لنشاطك.</p>
          </div>
          <Suspense
            fallback={
              <div className={s.pricingNotice} role="status">
                جاري تحميل الباقات والأسعار الحالية…
              </div>
            }
          >
            <LandingPricing />
          </Suspense>
          <p className={s.pricingFootnote}>
            الأسعار وحدود الاستخدام من الباقات المفعّلة حاليًا. الاشتراك السنوي يُدفع مقدمًا،
            وبيتجدد حد الردود شهريًا. راجع التفاصيل داخل حسابك قبل الدفع.
          </p>
        </section>

        <section id="faq" className={`${s.container} ${s.faqSectionCentered}`}>
          <div className={s.centerHeading}>
            <h2>
              أسئلة في بالك؟ <span>خلّينا نوضح.</span>
            </h2>
          </div>
          <div className={s.faqsCentered}>
            {faqs.map(([q, a]) => (
              <details key={q}>
                <summary>
                  {q}
                  <span aria-hidden="true">+</span>
                </summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className={s.container}>
          <div className={`${s.finalCta} ${s.draftingSection}`}>
            <div aria-hidden="true" className="drvo-drafting-grid" />
            <div aria-hidden="true" className={s.sectionRings} />
            <div className={s.draftingContent}>
              <h2>
                خلّي أول محادثة
                <br />
                <span>بداية لشغل أهدى.</span>
              </h2>
              <p>اعمل حسابك، عرّف مساعدك على نشاطك، وجرّبه بنفسك.</p>
              <TrialLink />
              <small>ابدأ على الخطة المجانية.</small>
            </div>
          </div>
        </section>
      </main>
      <footer className={`${s.container} ${s.footer}`}>
        <div>
          <BrandLogo surface="dark" className={s.logo} />
          <p>معلوماتك. بطريقتك. تحت إدارتك.</p>
        </div>
        <nav aria-label="روابط أسفل الصفحة">
          <a href="#pricing">الأسعار</a>
          <Link href="/privacy">الخصوصية</Link>
          <Link href="/terms">الشروط</Link>
          <Link href="/login">تسجيل الدخول</Link>
        </nav>
        <small>DRVO TECH © {new Date().getFullYear()}</small>
      </footer>
    </LandingMotion>
  );
}
