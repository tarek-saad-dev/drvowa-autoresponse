"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function SignupPage() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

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
    <section className="rounded-[2rem] border border-border/60 bg-card/55 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
      <CardHeader>
        <CardTitle className="text-3xl font-black leading-tight sm:text-4xl">إنشاء حساب</CardTitle>
        <CardDescription className="leading-6">ابدأ بإعداد موظف الاستقبال لنشاطك</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit}>
          {error ? <Alert variant="error">{error}</Alert> : null}
          <div>
            <Label htmlFor="fullName">الاسم الكامل</Label>
            <Input id="fullName" name="fullName" required autoComplete="name" />
          </div>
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
              autoComplete="new-password"
              required
              minLength={8}
              dir="ltr"
              className="text-start"
            />
          </div>
          <p className="text-center text-xs leading-5 text-muted-foreground">
            بإنشاء الحساب، أنت توافق على{" "}
            <Link
              href="/terms"
              className="font-medium text-primary hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              شروط الاستخدام
            </Link>{" "}
            و
            <Link
              href="/privacy"
              className="font-medium text-primary hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              سياسة الخصوصية
            </Link>
            .
          </p>
          <Button type="submit" size="lg" className="w-full text-base shadow-[0_0_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]" disabled={pending} loading={pending}>
            {pending ? "جارٍ الإنشاء..." : "إنشاء الحساب"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          لديك حساب؟{" "}
          <Link href="/login" className="font-medium text-primary">
            تسجيل الدخول
          </Link>
        </p>
      </CardContent>
    </section>
  );
}
