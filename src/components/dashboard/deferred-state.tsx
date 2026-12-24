import { Badge } from "@/components/ui/badge";

export function DeferredState({
  title,
  description,
  badge = "خارج V1",
}: {
  title: string;
  description: string;
  badge?: string;
}) {
  return (
    <section className="border-dashed">
      <div>
        <div className="flex items-center gap-2">
          <h2>{title}</h2>
          <Badge variant="warning">{badge}</Badge>
        </div>
        <p>{description}</p>
      </div>
      <div>
        <p className="text-sm text-muted-foreground">
          هذه الصفحة مؤجلة عن قصد وليست جزءاً من نطاق V1 الحالي.
        </p>
      </div>
    </section>
  );
}
