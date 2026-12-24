export function DailyActivitySummary({
  activity,
}: {
  activity: {
    conversationsToday: number;
    interventionsToday: number | null;
  } | null;
}) {
  if (!activity) {
    return (
      <section
        aria-label="نشاط اليوم"
        className="drvo-flow-section"
      >
        <p className="drvo-eyebrow">نشاط اليوم</p>
        <p className="mt-1 text-sm font-bold text-foreground/80">
          ملخص النشاط غير متاح حاليًا
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label="نشاط اليوم"
      className="drvo-flow-section"
    >
      <p className="drvo-eyebrow">نشاط اليوم</p>
      <div className="mt-4 flex flex-wrap gap-x-12 gap-y-4">
        <p>
          <span className="drvo-big-number block">
            {activity.conversationsToday.toLocaleString("en-US")}
          </span>
          <span className="mt-1 block text-[13px] text-muted-foreground">محادثة تمت متابعتها</span>
        </p>
        <p>
          {activity.interventionsToday == null ? (
            <span className="text-sm text-muted-foreground">التدخل البشري غير متاح</span>
          ) : (
            <>
              <span className="drvo-big-number block text-warning">
                {activity.interventionsToday.toLocaleString("en-US")}
              </span>
              <span className="mt-1 block text-[13px] text-muted-foreground">محتاجة تدخل بشري</span>
            </>
          )}
        </p>
      </div>
    </section>
  );
}
