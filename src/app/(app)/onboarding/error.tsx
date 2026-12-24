"use client";

export default function OnboardingError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main
      dir="rtl"
      className="flex min-h-[100dvh] w-full items-center justify-center bg-background px-6 text-foreground"
    >
      <div className="w-full max-w-md rounded-[2rem] border border-border/60 bg-card/55 p-8 text-center shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
        <p className="font-display text-3xl font-black">تعذر فتح صفحة الإعداد</p>
        <p className="mt-2 text-sm text-muted-foreground">
          حصل خطأ أثناء تحميل الإعداد. تقدر تحاول مرة أخرى بدون ما تفقد تقدمك المحفوظ على هذا الجهاز.
        </p>
        {error.digest ? (
          <p className="mt-3 font-mono text-[11px] text-muted-foreground" dir="ltr">
            ref: {error.digest}
          </p>
        ) : null}
        <button
          type="button"
          onClick={reset}
          className="mt-5 inline-flex min-h-12 items-center rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-primary-foreground shadow-[0_0_24px_color-mix(in_srgb,var(--primary)_30%,transparent)] transition hover:bg-primary-hover"
        >
          إعادة المحاولة
        </button>
      </div>
    </main>
  );
}
