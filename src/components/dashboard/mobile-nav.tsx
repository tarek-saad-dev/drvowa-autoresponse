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
      className="drvo-chrome-bar fixed inset-x-0 bottom-0 z-40 border-t border-border/80 px-1.5 pb-[max(.5rem,env(safe-area-inset-bottom))] pt-1.5 shadow-md lg:hidden"
    >
      <div
        className={cn(
          "mx-auto grid max-w-lg gap-0.5",
          primary.length >= 5 ? "grid-cols-5" : "grid-cols-4",
        )}
      >
        {primary.map((item) => {
          const active = isNavGroupActive(pathname, item);
          const isInbox = item.id === "inbox";

          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-w-0 flex-col items-center gap-1 rounded-2xl px-0.5 py-2 text-center transition-[background-color,color,transform] duration-150 [transition-timing-function:var(--ease-out)] active:scale-[.97] motion-reduce:transition-none motion-reduce:active:scale-100",
                isInbox && "-mt-0.5",
                active
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground active:bg-secondary",
              )}
            >
              <span
                className={cn(
                  "grid h-7 w-7 place-items-center transition-colors duration-150",
                  isInbox
                    && "h-9 w-9 rounded-2xl bg-primary text-primary-foreground shadow-sm",
                )}
              >
                <AppIcon name={item.id} className="h-5 w-5" />
              </span>
              <span className="max-w-full truncate text-[10px] font-black leading-none">
                {item.mobileLabel}
              </span>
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
