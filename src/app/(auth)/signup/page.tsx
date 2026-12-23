"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function SignupPage() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);

    const form = new FormData(event.currentTarget);
    const payload = {
      fullName: String(form.get("fullName") ?? ""),
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
    };

    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };

      if (!response.ok) {
        setError(data.error ?? data.message ?? "تعذر إنشاء الحساب");
        return;
      }

      // Navigate with a fresh document after setting the session cookie.
      // This prevents first-login App Router cache/session races on mobile Safari.
      window.location.assign("/choose-plan");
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
          إنشاء حساب
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          ابدأ على الخطة المجانية وجهّز مساعد واتساب لنشاطك في دقائق.
        </p>
      </div>

      <form className="space-y-5" onSubmit={onSubmit}>
        {error ? <Alert variant="error">{error}</Alert> : null}

        <div className="space-y-1.5">
          <Label htmlFor="fullName" className="text-sm font-semibold text-foreground">
            الاسم الكامل
          </Label>
          <Input
            id="fullName"
            name="fullName"
            required
            autoComplete="name"
            className="min-h-12 rounded-xl bg-card px-4 text-sm"
          />
        </div>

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
          <Label htmlFor="password" className="text-sm font-semibold text-foreground">
            كلمة المرور
          </Label>
          <div className="relative">
            <Input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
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
          <p className="text-xs text-muted-foreground">8 أحرف على الأقل.</p>
        </div>

        <p className="text-xs leading-5 text-muted-foreground">
          بإنشاء الحساب، أنت توافق على{" "}
          <Link
            href="/terms"
            className="font-semibold text-primary hover:underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            شروط الاستخدام
          </Link>{" "}
          و
          <Link
            href="/privacy"
            className="font-semibold text-primary hover:underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            سياسة الخصوصية
          </Link>
          .
        </p>

        <Button
          type="submit"
          size="lg"
          className="w-full rounded-xl text-base"
          disabled={pending}
          loading={pending}
        >
          {pending ? "جارٍ الإنشاء..." : "إنشاء الحساب"}
        </Button>
      </form>

      <p className="mt-7 text-sm text-muted-foreground">
        لديك حساب؟{" "}
        <Link href="/login" className="font-semibold text-primary hover:underline">
          تسجيل الدخول
        </Link>
      </p>
    </div>
  );
}
