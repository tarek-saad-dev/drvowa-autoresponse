"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AppIcon } from "@/components/ui/app-icon";

import {
  DASHBOARD_NAV_GROUPS,
  isNavGroupActive,
} from "@/constants/nav";
import { cn } from "@/lib/utils/cn";

export function MobileNav({
  showPlatformAdminLink = false,
}: {
  showPlatformAdminLink?: boolean;
}) {
  const pathname = usePathname();
  const primary = DASHBOARD_NAV_GROUPS.filter((item) => item.mobilePrimary);

  return (
    <nav
      aria-label="التنقل الرئيسي"
      className="drvo-nav-glass fixed inset-x-0 bottom-0 z-40 border-t border-[var(--hairline)] px-1.5 pb-[max(.45rem,env(safe-area-inset-bottom))] pt-1 lg:hidden"
    >
      <div
        className={cn(
          "mx-auto grid max-w-lg gap-0.5",
          primary.length >= 5 ? "grid-cols-5" : "grid-cols-4",
        )}
      >
        {primary.map((item) => {
          const active = isNavGroupActive(pathname, item);

          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? (pathname === item.href ? "page" : "true") : undefined}
              className={cn(
                // Exactly one active mark: neon label/icon plus a short
                // glowing underline. No filled capsule and no special
                // inbox fill — two highlights read as two active tabs.
                "relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 px-0.5 py-1.5 text-center transition-colors motion-reduce:transition-none",
                active ? "text-primary" : "text-muted-foreground active:text-foreground",
              )}
            >
              <AppIcon name={item.id} className="h-[22px] w-[22px]" />
              <span className={cn("max-w-full truncate text-[11px] leading-none", active ? "font-black" : "font-semibold")}>
                {item.mobileLabel}
              </span>
              <span
                aria-hidden="true"
                className={cn("h-[3px] w-5 rounded-full", active ? "bg-primary shadow-[0_0_10px_var(--primary)]" : "bg-transparent")}
              />
            </Link>
          );
        })}
      </div>
      {showPlatformAdminLink ? (
        <Link href="/admin" className="sr-only">
          إدارة المنصة
        </Link>
      ) : null}
    </nav>
  );
}
