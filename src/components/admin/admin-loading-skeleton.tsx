/**
 * Partial loading placeholders for the admin area.
 *
 * The admin layout (header + navigation) stays mounted and interactive;
 * only the page body is replaced by a content-shaped skeleton while the
 * next route streams in. This replaces the old full-area spinner that
 * blocked every admin navigation. RTL-safe: logical spacing only, no
 * left/right positioning.
 */

function Bar({ className }: { className: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-lg bg-surface motion-reduce:animate-none ${className}`}
    />
  );
}

/** Skeleton for one streamed section inside an already-rendered page. */
export function AdminSectionSkeleton({ label }: { label: string }) {
  return (
    <section
      role="status"
      aria-busy="true"
      aria-label={label}
      className="my-6 space-y-4 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5"
    >
      <span className="sr-only">{label}</span>
      <Bar className="h-6 w-56 max-w-full" />
      <Bar className="h-4 w-80 max-w-full" />
      <div className="space-y-2">
        {[0, 1, 2].map((row) => (
          <Bar key={row} className="h-11 w-full" />
        ))}
      </div>
    </section>
  );
}

/** Page-body skeleton shown during admin route transitions. */
export function AdminPageSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="جاري تحميل صفحة الإدارة" className="space-y-6 pb-8">
      <span className="sr-only">جاري تحميل صفحة الإدارة…</span>
      <section aria-hidden="true" className="space-y-3 rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <Bar className="h-4 w-32" />
        <Bar className="h-8 w-72 max-w-full" />
        <Bar className="h-4 w-full max-w-xl" />
        <Bar className="h-4 w-2/3 max-w-md" />
      </section>
      <section aria-hidden="true" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((card) => (
          <div key={card} className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
            <Bar className="h-4 w-24" />
            <Bar className="h-9 w-32" />
            <Bar className="h-3 w-40 max-w-full" />
          </div>
        ))}
      </section>
      <section aria-hidden="true" className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
        <Bar className="h-6 w-48" />
        {[0, 1, 2, 3, 4].map((row) => (
          <Bar key={row} className="h-11 w-full" />
        ))}
      </section>
    </div>
  );
}
