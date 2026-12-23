import Link from "next/link";
import type { ReactNode } from "react";

import { AuthShowcase } from "@/components/auth/auth-showcase";
import { BrandLogo } from "@/components/brand/brand-logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { APP_NAME } from "@/constants/app";

/**
 * Editorial split-screen entry point for login, signup and password recovery.
 * Avoids generic floating centered cards; pairs an open, spacious form column
 * with a live DRVO conversation centerpiece on desktop.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh flex-1 bg-background lg:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)]">
      <div className="flex min-w-0 flex-col justify-between px-6 py-6 sm:px-10 sm:py-8 lg:px-14 xl:px-20">
        <header className="flex items-center justify-between gap-4">
          <Link
            href="/"
            aria-label={APP_NAME}
            className="inline-flex items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            <BrandLogo priority className="h-9 w-auto max-w-[14rem] sm:h-10" />
          </Link>
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="text-xs font-semibold text-muted-foreground transition-colors duration-150 hover:text-foreground"
            >
              الرئيسية
            </Link>
            <ThemeToggle />
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-12">
          {children}
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-5 text-xs text-muted-foreground">
          <span>DRVO AutoRespond</span>
          <nav aria-label="روابط قانونية" className="flex items-center gap-4">
            <Link href="/privacy" className="transition-colors duration-150 hover:text-foreground">
              الخصوصية
            </Link>
            <Link href="/terms" className="transition-colors duration-150 hover:text-foreground">
              الشروط
            </Link>
          </nav>
        </footer>
      </div>

      <aside
        aria-label="عرض توضيحي لطريقة عمل DRVO"
        className="hidden min-w-0 border-r border-border lg:block"
      >
        <AuthShowcase />
      </aside>
    </div>
  );
}
