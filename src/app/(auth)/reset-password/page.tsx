"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const confirm = String(form.get("confirm") ?? "");
    if (password !== confirm) {
      setError("كلمتا المرور غير متطابقتين");
      setPending(false);
      return;
    }
    try {
      const response = await fetch("/api/auth/password-reset/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };
      if (!response.ok) {
        setError(data.error ?? data.code ?? "تعذر تحديث كلمة المرور");
        return;
      }
      router.push("/login");
      router.refresh();
    } catch {
      setError("حدث خطأ في الاتصال. حاول مرة أخرى.");
    } finally {
      setPending(false);
    }
  }

  if (!token) {
    return (
      <section className="rounded-[2rem] border border-border/60 bg-card/55 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
        <CardHeader>
          <CardTitle className="text-3xl font-black leading-tight sm:text-4xl">رابط غير صالح</CardTitle>
          <CardDescription className="leading-6">اطلب رابطاً جديداً من صفحة الاستعادة.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/forgot-password" className="text-sm font-medium text-primary">
            طلب رابط جديد
          </Link>
        </CardContent>
      </section>
    );
  }

  return (
    <section className="rounded-[2rem] border border-border/60 bg-card/55 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
      <CardHeader>
        <CardTitle className="text-3xl font-black leading-tight sm:text-4xl">تعيين كلمة مرور جديدة</CardTitle>
        <CardDescription className="leading-6">اختر كلمة مرور من 8 أحرف على الأقل.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit}>
          {error ? <Alert variant="error">{error}</Alert> : null}
          <div>
            <Label htmlFor="password">كلمة المرور الجديدة</Label>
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
          <div>
            <Label htmlFor="confirm">تأكيد كلمة المرور</Label>
            <Input
              id="confirm"
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              dir="ltr"
              className="text-start"
            />
          </div>
          <Button type="submit" size="lg" className="w-full text-base shadow-[0_0_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]" disabled={pending} loading={pending}>
            {pending ? "جارٍ الحفظ..." : "حفظ كلمة المرور"}
          </Button>
        </form>
      </CardContent>
    </section>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <section className="rounded-[2rem] border border-border/60 bg-card/55 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
          <CardHeader>
            <CardTitle className="text-3xl font-black leading-tight sm:text-4xl">تحميل…</CardTitle>
          </CardHeader>
        </section>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
