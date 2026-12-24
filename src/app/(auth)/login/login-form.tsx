"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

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
    <section className="rounded-[2rem] border border-border/60 bg-card/55 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
      <CardHeader>
        <CardTitle className="text-3xl font-black leading-tight sm:text-4xl">تسجيل الدخول</CardTitle>
        <CardDescription className="leading-6">ادخل إلى مساحة عملك في DRVO AutoRespond</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit}>
          {error ? <Alert variant="error">{error}</Alert> : null}
          <div>
            <Label htmlFor="email">البريد الإلكتروني</Label>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              dir="ltr"
              className="text-start"
            />
          </div>
          <div>
            <Label htmlFor="password">كلمة المرور</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              dir="ltr"
              className="text-start"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="rememberMe" className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
              <input
                id="rememberMe"
                name="rememberMe"
                type="checkbox"
                className="h-4 w-4 cursor-pointer rounded-sm accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              تذكرني
            </label>
            <Link href="/forgot-password" className="text-xs text-primary hover:underline">
              نسيت كلمة المرور؟
            </Link>
          </div>
          <Button type="submit" size="lg" className="w-full text-base shadow-[0_0_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]" disabled={pending} loading={pending}>
            {pending ? "جارٍ الدخول..." : "دخول"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          ليس لديك حساب؟{" "}
          <Link href="/signup" className="font-medium text-primary">
            إنشاء حساب
          </Link>
        </p>
      </CardContent>
    </section>
  );
}
