"use client";

import { useEffect, useState } from "react";
import { AppIcon } from "@/components/ui/app-icon";

type ThemeMode = "light" | "dark";

function currentTheme(): ThemeMode {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeMode | null>(null);

  useEffect(() => {
    // Dark is the default; only the user's saved toggle choice changes
    // it — the OS color scheme must not flip the cinematic surface.
    setTheme(currentTheme());
  }, []);

  function toggleTheme() {
    const next: ThemeMode = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
    localStorage.setItem("drvo-theme", next);
    setTheme(next);
  }

  const dark = theme === "dark";
  const mounted = theme !== null;

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-pressed={dark}
      className="drvo-glass group grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm text-muted-foreground transition motion-reduce:transition-none hover:border-primary/40 hover:text-primary"
      aria-label={!mounted ? "تبديل المظهر" : dark ? "تفعيل الوضع الفاتح" : "تفعيل الوضع الداكن"}
      title={!mounted ? "المظهر" : dark ? "الوضع الفاتح" : "الوضع الداكن"}
    >
      <AppIcon
        name={dark ? "sun" : "moon"}
        className="h-[18px] w-[18px] transition-transform duration-200 group-active:scale-90 motion-reduce:transition-none"
      />
    </button>
  );
}
