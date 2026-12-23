"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);

    const form = new FormData(event.currentTarget);
    const payload = {
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
      rememberMe: form.has("rememberMe"),
    };

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        redirectTo?: string;
      };

      if (!response.ok) {
        setError(data.error ?? data.message ?? "تعذر تسجيل الدخول");
        return;
      }

      // Server computes redirectTo from TblPlatformAdmin + businesses (not client-trusted).
      const redirectTo =
        data.redirectTo === "/admin"
        || data.redirectTo === "/dashboard"
        || data.redirectTo === "/choose-plan"
          ? data.redirectTo
          : "/dashboard";

      // New session cookies need a fresh document navigation (especially iOS Safari).
      // Avoid racing router.push() against router.refresh() after authentication.
      window.location.assign(redirectTo);
    } catch {
      setError("حدث خطأ في الاتصال. حاول مرة أخرى.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          تسجيل الدخول
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          ادخل إلى مساحة عملك لمتابعة المحادثات وإدارة المساعد.
        </p>
      </div>

      <form className="space-y-5" onSubmit={onSubmit}>
        {error ? <Alert variant="error">{error}</Alert> : null}

        <div className="space-y-1.5">
          <Label htmlFor="email" className="text-sm font-semibold text-foreground">
            البريد الإلكتروني
          </Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="name@company.com"
            required
            dir="ltr"
            className="min-h-12 rounded-xl bg-card px-4 text-start text-sm"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="password" className="mb-0 text-sm font-semibold text-foreground">
              كلمة المرور
            </Label>
            <Link
              href="/forgot-password"
              className="text-xs font-semibold text-primary transition-colors duration-150 hover:text-primary-hover hover:underline"
            >
              نسيت كلمة المرور؟
            </Link>
          </div>
          <div className="relative">
            <Input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              dir="ltr"
              className="min-h-12 rounded-xl bg-card pe-16 ps-4 text-start text-sm"
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
              className="absolute inset-y-1.5 left-1.5 rounded-lg px-2.5 text-xs font-semibold text-muted-foreground transition-colors duration-150 hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {showPassword ? "إخفاء" : "إظهار"}
            </button>
          </div>
        </div>

        <label
          htmlFor="rememberMe"
          className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-foreground"
        >
          <input
            id="rememberMe"
            name="rememberMe"
            type="checkbox"
            className="h-4 w-4 cursor-pointer rounded-sm accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
          تذكرني
        </label>

        <Button
          type="submit"
          size="lg"
          className="w-full rounded-xl text-base"
          disabled={pending}
          loading={pending}
        >
          {pending ? "جارٍ الدخول..." : "دخول"}
        </Button>
      </form>

      <p className="mt-7 text-sm text-muted-foreground">
        ليس لديك حساب؟{" "}
        <Link href="/signup" className="font-semibold text-primary hover:underline">
          إنشاء حساب جديد
        </Link>
      </p>
    </div>
  );
}
