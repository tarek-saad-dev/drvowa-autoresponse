"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          رابط غير صالح
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          اطلب رابطاً جديداً من صفحة استعادة كلمة المرور.
        </p>
        <Link
          href="/forgot-password"
          className="mt-6 inline-block text-sm font-semibold text-primary hover:underline"
        >
          طلب رابط جديد
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          تعيين كلمة مرور جديدة
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          اختر كلمة مرور من 8 أحرف على الأقل.
        </p>
      </div>

      <form className="space-y-5" onSubmit={onSubmit}>
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div className="space-y-1.5">
          <Label htmlFor="password" className="text-sm font-semibold text-foreground">
            كلمة المرور الجديدة
          </Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            dir="ltr"
            className="min-h-12 rounded-xl bg-card px-4 text-start text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="confirm" className="text-sm font-semibold text-foreground">
            تأكيد كلمة المرور
          </Label>
          <Input
            id="confirm"
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            dir="ltr"
            className="min-h-12 rounded-xl bg-card px-4 text-start text-sm"
          />
        </div>
        <Button
          type="submit"
          size="lg"
          className="w-full rounded-xl text-base"
          disabled={pending}
          loading={pending}
        >
          {pending ? "جارٍ الحفظ..." : "حفظ كلمة المرور"}
        </Button>
      </form>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div>
          <h1 className="font-display text-2xl font-bold text-foreground">تحميل…</h1>
        </div>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
