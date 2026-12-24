"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { AppIcon } from "@/components/ui/app-icon";
import {
  DASHBOARD_NAV_GROUPS,
  getNavGroupChildren,
  isNavGroupActive,
  isNavHrefActive,
} from "@/constants/nav";
import { APP_NAME } from "@/constants/app";
import { cn } from "@/lib/utils/cn";

export function DashboardSidebar({
  showPlatformAdminLink = false,
  userName = "",
  planName = null,
}: {
  showPlatformAdminLink?: boolean;
  userName?: string;
  planName?: string | null;
}) {
  const pathname = usePathname();
  const [userExpanded, setUserExpanded] = useState<Record<string, boolean>>({});
  const displayName = userName.trim() || "حسابي";
  const avatarInitial = Array.from(displayName)[0]?.toLocaleUpperCase() ?? "؟";
  const displayPlan = planName?.trim() || "الباقة غير محددة";

  // One active mark only: neon label/icon + a short glowing bar on the
  // start edge over light glass — never a filled neon block.
  const itemClass = (active: boolean) =>
    cn(
      "group relative flex min-h-11 items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none",
      active
        ? "bg-white/[0.06] font-extrabold text-[#4dff6a] before:absolute before:inset-y-2.5 before:start-0 before:w-[3px] before:rounded-full before:bg-[#4dff6a] before:shadow-[0_0_10px_#4dff6a]"
        : "text-sidebar-muted hover:bg-white/5 hover:text-sidebar-foreground",
    );

  return (
    <aside className="sticky top-0 flex h-dvh w-[16.5rem] shrink-0 flex-col border-e border-white/[0.08] bg-[linear-gradient(180deg,#0a100c,#050807_55%)] px-3 py-4 text-sidebar-foreground">
      <div className="px-3 pb-5 pt-1">
        <Link href="/dashboard" aria-label={APP_NAME} className="block rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <BrandLogo surface="dark" priority className="h-auto w-full max-w-[12.5rem]" />
        </Link>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="القائمة الرئيسية">
        <div className="space-y-1">
          {DASHBOARD_NAV_GROUPS.map((group) => {
            const groupActive = isNavGroupActive(pathname, group);
            const children = getNavGroupChildren(group);
            const hasChildren = children.length > 0;
            const expanded = hasChildren
              ? (userExpanded[group.id] ?? groupActive)
              : false;

            if (!hasChildren) {
              return (
                <Link
                  key={group.id}
                  href={group.href}
                  className={itemClass(groupActive)}
                >
                  <span
                    className={cn(
                      "grid h-8 w-8 shrink-0 place-items-center rounded-xl text-base transition",
                      groupActive ? "bg-[#4dff6a]/12 text-current" : "bg-white/6",
                    )}
                  >
                    <AppIcon name={group.id} className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{group.label}</span>
                </Link>
              );
            }

            return (
              <div key={group.id} className="space-y-1">
                <div className={cn(itemClass(groupActive), "gap-1 pe-1")}>
                  <Link
                    href={group.href}
                    aria-current={isNavHrefActive(pathname, group.href) ? "page" : undefined}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <span
                      className={cn(
                        "grid h-8 w-8 shrink-0 place-items-center rounded-xl text-base",
                        groupActive ? "bg-[#4dff6a]/12 text-current" : "bg-white/6",
                      )}
                    >
                      <AppIcon name={group.id} className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{group.label}</span>
                  </Link>
                  <button
                    type="button"
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-xs opacity-70 transition hover:bg-white/10 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    aria-expanded={expanded}
                    aria-label={expanded ? `طي ${group.label}` : `فتح ${group.label}`}
                    onClick={() =>
                      setUserExpanded((prev) => ({
                        ...prev,
                        [group.id]: !(prev[group.id] ?? groupActive),
                      }))
                    }
                  >
                    <span
                      className={cn(
                        "inline-block transition-transform motion-reduce:transition-none",
                        expanded ? "rotate-90" : "",
                      )}
                      aria-hidden
                    >
                      <AppIcon name="chevron" className="h-4 w-4" />
                    </span>
                  </button>
                </div>

                {expanded ? (
                  <div className="ms-3 space-y-0.5 border-s border-white/10 ps-3">
                    {children.map((child) => {
                      const active = isNavHrefActive(pathname, child.href);
                      return (
                        <Link
                          key={child.href + child.key}
                          href={child.href}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex min-h-10 items-center gap-2 rounded-xl px-2.5 py-2 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none",
                            active
                              ? "bg-white/[0.06] font-extrabold text-[#4dff6a]"
                              : "text-sidebar-muted hover:bg-white/5 hover:text-sidebar-foreground",
                          )}
                        >
                          <span className="opacity-70"><AppIcon name={child.key === "Billing" ? "billing" : child.key === "Integrations" ? "integrations" : "settings"} className="h-4 w-4" /></span>
                          <span className="truncate">{child.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {showPlatformAdminLink ? (
          <Link
            href="/admin"
            className="mt-5 flex min-h-11 items-center gap-3 rounded-2xl border border-[#4dff6a]/30 bg-[#4dff6a]/[0.06] px-3 py-3 text-sm font-bold text-[#9dffab] transition-colors hover:bg-[#4dff6a]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-[#4dff6a]/15"><AppIcon name="admin" className="h-5 w-5" /></span>
            <span>إدارة المنصة</span>
          </Link>
        ) : null}
      </nav>
      <footer className="mt-3 shrink-0 border-t border-white/10 pt-3">
        <Link
          href="/dashboard/settings?tab=account"
          aria-label={`الحساب: ${displayName}، الباقة: ${displayPlan}`}
          title={`${displayName} — ${displayPlan}`}
          className="group flex min-w-0 items-center gap-3 rounded-2xl px-2.5 py-3 transition-colors hover:bg-white/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <span
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#4dff6a]/12 text-base font-bold text-[#9dffab] ring-1 ring-[#4dff6a]/35"
            aria-hidden="true"
          >
            {avatarInitial}
          </span>
          <span className="min-w-0 flex-1 text-start">
            <span className="block truncate text-sm font-bold text-sidebar-foreground">
              {displayName}
            </span>
            <span className="mt-0.5 block truncate text-xs text-sidebar-muted">
              {displayPlan}
            </span>
          </span>
        </Link>
      </footer>
    </aside>
  );
}
