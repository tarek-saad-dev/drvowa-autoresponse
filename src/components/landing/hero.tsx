"use client";

import Link from "next/link";

import { LandingConversationFlow } from "@/components/landing/conversation-flow";
import { Button } from "@/components/ui/button";

export function LandingHero() {
  return (
    <section className="relative isolate overflow-hidden">
      <div aria-hidden="true" className="drvo-drafting-grid" />
      <div aria-hidden="true" className="drvo-focus-rings" />

      <div className="relative z-10 mx-auto grid max-w-7xl gap-7 px-4 pb-10 pt-8 sm:min-h-[calc(100svh-4rem)] sm:gap-10 sm:px-6 sm:pb-16 sm:pt-16 lg:grid-cols-[0.88fr_1.12fr] lg:items-center lg:gap-10 lg:px-8 lg:pb-16 lg:pt-10 xl:grid-cols-[0.82fr_1.18fr] xl:gap-16 xl:pb-20 xl:pt-14 2xl:max-w-[1480px]">
        <div className="relative z-10">
          <h1 className="max-w-2xl font-display text-[2.65rem] font-bold leading-[1.08] tracking-[-0.04em] text-foreground sm:text-5xl sm:leading-[1.14] lg:text-[3.55rem] lg:leading-[1.1] xl:text-[4.25rem] 2xl:text-[4.7rem]">
            مساعدك إنت.
            <span className="block text-primary">
              بطريقتك.
            </span>
          </h1>

          <p className="mt-4 max-w-xl text-[15px] leading-7 text-muted-foreground sm:mt-5 sm:text-lg sm:leading-8 lg:max-w-[34rem] xl:text-[1.18rem] xl:leading-9">
            تعلّمه، تحدد صلاحياته، ويتابع معاك. يشتغل على رسائل العملاء،
            يساعد فريقك، ويرجع لك في الحالات اللي محتاجة قرار بشري.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-2.5 min-[390px]:grid-cols-2 sm:mt-7 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
            <Link href="/signup">
              <Button size="lg" className="w-full rounded-xl sm:min-w-36">
                ابدأ الآن
              </Button>
            </Link>
            <Link href="#story">
              <Button size="lg" variant="outline" className="w-full rounded-xl sm:w-auto">
                افهم البرنامج
              </Button>
            </Link>
          </div>

          <div className="mt-5 flex flex-wrap gap-2 text-xs font-semibold text-muted-foreground sm:mt-8">
            {["للبيزنس", "لشغلك", "ليك شخصيًا"].map((item) => (
              <span
                key={item}
                className="rounded-lg border border-border bg-card px-3 py-1.5"
              >
                {item}
              </span>
            ))}
          </div>
        </div>

        <div className="relative lg:min-w-0">
          <LandingConversationFlow />
        </div>
      </div>
    </section>
  );
}
