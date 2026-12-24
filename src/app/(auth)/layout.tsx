import Link from "next/link";
import type { ReactNode } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { APP_NAME } from "@/constants/app";

/**
 * Cinematic account entry: the handshake scene carries the brand moment on
 * charcoal, and the form sits in light glass beside it. Scene colors are the
 * fixed brand foundations; the form side uses semantic tokens so it follows
 * the active theme (dark by default).
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="relative isolate flex min-h-full flex-1 flex-col overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 start-1/4 -z-10 h-96 w-96 rounded-full bg-primary/10 blur-3xl"
      />
      <div className="absolute left-4 top-4 z-10 sm:left-6 sm:top-6">
        <ThemeToggle />
      </div>
      <div className="mx-auto grid w-full max-w-6xl flex-1 items-stretch gap-5 px-4 py-6 sm:px-6 sm:py-10 lg:grid-cols-[1.08fr_0.92fr] lg:gap-8">
        <section className="relative isolate min-h-64 overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)] lg:min-h-full">
          {/* Decorative brand still: the copy beside it carries the meaning. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/welcome-handshake.jpg"
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover object-[center_30%]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[var(--brand-ink)] via-[var(--brand-ink)]/45 to-transparent"
          />
          <div className="relative flex h-full flex-col justify-between gap-10 p-6 sm:p-8">
            <Link
              href="/"
              aria-label={APP_NAME}
              className="inline-block w-fit rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              <BrandLogo priority surface="dark" className="h-9 w-auto max-w-[min(100%,15rem)] sm:h-10" />
            </Link>
            <div className="max-w-md">
              <p className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
                موظفك الذكي على واتساب
              </p>
              <p className="mt-4 font-display text-4xl font-black leading-[1.18] sm:text-5xl">
                بيرد على عملائك،
                <br />
                وإنت مركز في شغلك
              </p>
              <p className="mt-3 text-sm leading-7 text-white/70" dir="ltr">
                DRVO / YOUR WORKSPACE
              </p>
            </div>
          </div>
        </section>
        <div className="flex min-w-0 flex-col justify-center">{children}</div>
      </div>
    </div>
  );
}
