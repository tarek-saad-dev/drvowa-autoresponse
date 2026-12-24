"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";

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
    <section className="rounded-[2rem] border border-border/60 bg-card/55 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl">
      <CardHeader>
        <CardTitle className="text-3xl font-black leading-tight sm:text-4xl">استعادة كلمة المرور</CardTitle>
        <CardDescription className="leading-6">
          أدخل بريدك وسنرسل رابط إعادة التعيين إن وُجد حساب مرتبط به.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {done ? (
          <div className="space-y-4">
            <Alert variant={deliveryConfigured ? "success" : "warning"}>
              {deliveryConfigured
                ? "إن وُجد حساب بهذا البريد، ستصل تعليمات إعادة التعيين قريباً."
                : "إن وُجد حساب بهذا البريد، تم تسجيل طلب الاستعادة. إرسال البريد غير مفعّل حالياً — تواصل مع الدعم إن احتجت مساعدة لتسجيل الدخول."}
            </Alert>
            <p className="text-center text-sm">
              <Link href="/login" className="font-medium text-primary">
                العودة لتسجيل الدخول
              </Link>
            </p>
          </div>
        ) : (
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
            <Button type="submit" size="lg" className="w-full text-base shadow-[0_0_28px_color-mix(in_srgb,var(--primary)_35%,transparent)]" disabled={pending} loading={pending}>
              {pending ? "جارٍ الإرسال..." : "إرسال رابط الاستعادة"}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              <Link href="/login" className="font-medium text-primary">
                العودة لتسجيل الدخول
              </Link>
            </p>
          </form>
        )}
      </CardContent>
    </section>
  );
}
