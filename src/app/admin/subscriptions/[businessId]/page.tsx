import Link from "next/link";
import { notFound } from "next/navigation";

import { getAdminCustomerDetail } from "@/modules/billing/admin-customer-detail";
import { usageEventLabel } from "@/modules/billing/admin-customer-detail-view";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";

export const dynamic = "force-dynamic";

const fmt = new Intl.NumberFormat("ar-EG", { maximumFractionDigits: 0 });
const fmtMoney = new Intl.NumberFormat("ar-EG", { maximumFractionDigits: 2 });
const cairoDateTime = new Intl.DateTimeFormat("ar-EG", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Africa/Cairo",
});

function dateTime(value: Date | null): string {
  return value ? cairoDateTime.format(value) + " بتوقيت القاهرة" : "—";
}

const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "نشط",
  TRIALING: "تجربة",
  PAST_DUE: "متأخر",
  EXPIRED: "منتهي",
  CANCELED: "ملغي",
  INACTIVE: "غير مفعّل",
};

const WHATSAPP_DB_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "متصل (مسجل)",
  PENDING: "في انتظار الربط",
  ERROR: "خطأ (مسجل)",
  DISCONNECTED: "مفصول",
  INACTIVE: "غير مفعّل",
};

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      {hint ? <p className="mt-1 text-xs leading-6 text-muted-foreground">{hint}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border py-2.5 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}

export default async function AdminCustomerDetailPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  await requirePlatformAdmin();
  const { businessId } = await params;
  const detail = await getAdminCustomerDetail(businessId);
  if (!detail) notFound();

  const subscription = detail.subscription;

  return (
    <div className="space-y-6 pb-8">
      <header className="rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <Link
          href="/admin/subscriptions"
          className="text-sm font-bold text-primary hover:underline"
        >
          ← العملاء والاشتراكات
        </Link>
        <h1 className="mt-3 font-display text-2xl font-bold tracking-tight sm:text-3xl">
          {detail.name}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <span dir="ltr">{detail.slug}</span>
          {" · "}
          {detail.category}
          {detail.businessStatus !== "ACTIVE"
            ? ` · حالة النشاط: ${detail.businessStatus}`
            : ""}
        </p>
        <dl className="mt-4 grid gap-x-8 sm:grid-cols-2">
          <Row label="تاريخ الانضمام" value={dateTime(detail.joinedAtUtc)} />
          <Row
            label="اكتمال التسجيل"
            value={
              detail.onboardingCompletedAtUtc
                ? dateTime(detail.onboardingCompletedAtUtc)
                : "غير مكتمل"
            }
          />
          <Row
            label="آخر نشاط ملحوظ"
            value={
              detail.lastActivity
                ? `${dateTime(detail.lastActivity.at)} (${detail.lastActivity.source})`
                : "لا يوجد نشاط مسجل بعد"
            }
          />
          <Row
            label="المدفوعات المعتمدة"
            value={`${fmt.format(detail.payments.approvedCount)} عملية · ${fmtMoney.format(detail.payments.approvedEgp)} ج.م${detail.payments.pendingCount ? ` · ${fmt.format(detail.payments.pendingCount)} بانتظار المراجعة` : ""}`}
          />
        </dl>
      </header>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="المالك">
          {detail.owners.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              لا يوجد مالك نشط مسجل لهذا النشاط.
            </p>
          ) : (
            <ul className="space-y-3">
              {detail.owners.map((owner) => (
                <li key={owner.email} className="text-sm">
                  <p className="font-bold">{owner.name}</p>
                  <p className="mt-0.5 text-muted-foreground" dir="ltr">
                    {owner.email}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="الاشتراك الحالي">
          {!subscription ? (
            <p className="text-sm text-muted-foreground">
              لا يوجد اشتراك مسجل لهذا النشاط بعد.
            </p>
          ) : (
            <dl>
              <Row
                label="الباقة"
                value={
                  <>
                    {subscription.planName ?? "—"}
                    {subscription.planCode ? (
                      <span className="mr-2 text-xs text-muted-foreground" dir="ltr">
                        {subscription.planCode}
                      </span>
                    ) : null}
                  </>
                }
              />
              <Row
                label="الحالة"
                value={
                  SUBSCRIPTION_STATUS_LABELS[subscription.status ?? ""] ??
                  subscription.status ??
                  "—"
                }
              />
              <Row
                label="سعر الخطة الحالي"
                value={
                  subscription.monthlyPrice === null
                    ? "—"
                    : `${fmtMoney.format(subscription.monthlyPrice)} ${subscription.currency ?? ""}`
                }
              />
              <Row label="بداية الفترة" value={dateTime(subscription.periodStartUtc)} />
              <Row
                label="نهاية الفترة"
                value={
                  subscription.planCode === "PRIVATE_UNLIMITED"
                    ? "بدون انتهاء"
                    : dateTime(subscription.periodEndUtc)
                }
              />
            </dl>
          )}
        </Section>

        <Section
          title="واتساب"
          hint="الحالة المعروضة هي المسجلة في قاعدة البيانات، وليست فحصًا حيًا. للتشخيص الحي والحوادث راجع صفحة واتساب في الأدمن."
        >
          {detail.whatsapp.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              لا يوجد اتصال واتساب مسجل لهذا النشاط.
            </p>
          ) : (
            <ul className="space-y-4">
              {detail.whatsapp.map((connection) => (
                <li
                  key={connection.channelConnectionId}
                  className="rounded-xl border border-border p-4 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold">{connection.displayName || "WhatsApp"}</p>
                    <span
                      className={
                        "rounded-full px-3 py-1 text-xs font-bold " +
                        (connection.dbStatus === "ACTIVE" && connection.isActive
                          ? "bg-success-soft text-success"
                          : connection.dbStatus === "ERROR"
                            ? "bg-destructive-soft text-destructive"
                            : "bg-warning-soft text-warning")
                      }
                    >
                      {WHATSAPP_DB_STATUS_LABELS[connection.dbStatus] ??
                        connection.dbStatus}
                      {connection.isActive ? "" : " · غير مفعّل"}
                    </span>
                  </div>
                  <p className="mt-2 text-muted-foreground" dir="ltr">
                    {connection.maskedPhone || "—"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    آخر تحديث للحالة: {dateTime(connection.updatedAtUtc)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <Link
            href="/admin/whatsapp"
            className="mt-4 inline-block text-sm font-bold text-primary hover:underline"
          >
            تشخيص واتساب الحي ←
          </Link>
        </Section>

        <Section
          title="الاستهلاك — آخر 30 يومًا"
          hint="أحداث الاستخدام المسجلة وطلبات AI؛ أرقام تشغيلية للمتابعة، وليست حدود الباقة أو رصيدًا متبقيًا."
        >
          <dl>
            {detail.usage30d.map((entry) => (
              <Row
                key={entry.eventType}
                label={usageEventLabel(entry.eventType)}
                value={fmt.format(entry.quantity)}
              />
            ))}
            <Row
              label="طلبات AI مسجلة"
              value={`${fmt.format(detail.aiUsage30d.requests)} طلب · $${detail.aiUsage30d.estimatedUsd.toFixed(4)} تكلفة تقديرية`}
            />
          </dl>
          {detail.usage30d.length === 0 && detail.aiUsage30d.requests === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              لا يوجد استهلاك مسجل في آخر 30 يومًا.
            </p>
          ) : null}
        </Section>
      </div>
    </div>
  );
}
