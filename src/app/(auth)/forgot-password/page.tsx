"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function ForgotPasswordPage() {
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [deliveryConfigured, setDeliveryConfigured] = useState(true);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    try {
      const response = await fetch("/api/auth/password-reset/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        emailDeliveryConfigured?: boolean;
      };
      if (!response.ok) {
        setError(data.error ?? "تعذر إرسال الطلب");
        return;
      }
      setDeliveryConfigured(data.emailDeliveryConfigured !== false);
      setDone(true);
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
          استعادة كلمة المرور
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          أدخل بريدك وسنرسل رابط إعادة التعيين إن وُجد حساب مرتبط به.
        </p>
      </div>

      {done ? (
        <div className="space-y-5">
          <Alert variant={deliveryConfigured ? "success" : "warning"}>
            {deliveryConfigured
              ? "إن وُجد حساب بهذا البريد، ستصل تعليمات إعادة التعيين قريباً."
              : "إن وُجد حساب بهذا البريد، تم تسجيل طلب الاستعادة. إرسال البريد غير مفعّل حالياً — تواصل مع الدعم إن احتجت مساعدة لتسجيل الدخول."}
          </Alert>
          <p className="text-sm">
            <Link href="/login" className="font-semibold text-primary hover:underline">
              العودة لتسجيل الدخول
            </Link>
          </p>
        </div>
      ) : (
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
          <Button
            type="submit"
            size="lg"
            className="w-full rounded-xl text-base"
            disabled={pending}
            loading={pending}
          >
            {pending ? "جارٍ الإرسال..." : "إرسال رابط الاستعادة"}
          </Button>
          <p className="pt-2 text-sm text-muted-foreground">
            <Link href="/login" className="font-semibold text-primary hover:underline">
              العودة لتسجيل الدخول
            </Link>
          </p>
        </form>
      )}
    </div>
  );
}
