"use client";

import { useCallback, useEffect, useState } from "react";

import { readApiJson } from "@/components/dashboard/crm/labels";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import {
  GAP_CAUSE_LABELS,
  type GapCause,
} from "@/modules/ai/knowledge-gap";

type ClusterView = {
  clusterKey: string;
  representativeQuestion: string;
  variants: string[];
  volume: number;
  cause: GapCause;
  causeReason: string;
  priorityScore: number;
};

type DraftView = {
  id: string;
  title: string;
  content: string;
  category: string;
  aliases: string[];
  cause: GapCause;
  volume: number;
  priorityScore: number;
};

type ReportView = {
  markdown: string;
  unavailableSections: string[];
};

const CATEGORY_OPTIONS = [
  { value: "FAQ", label: "أسئلة شائعة" },
  { value: "SERVICE", label: "خدمات وأسعار" },
  { value: "LOCATION_INFO", label: "فروع ومواعيد" },
  { value: "POLICY", label: "سياسات" },
  { value: "ABOUT", label: "عن النشاط" },
  { value: "CUSTOM", label: "مخصص" },
];

/**
 * Minimal owner surface for M5: ranked knowledge gaps, draft proposals
 * awaiting human approval (approval creates INACTIVE knowledge; the
 * owner writes the real answer), and the weekly owner report
 * (generation only — nothing is sent). Degrades to an unavailable note
 * before migration 121 is applied instead of breaking the page.
 */
export function KnowledgeGapsPanel() {
  const [clusters, setClusters] = useState<ClusterView[] | null>(null);
  const [drafts, setDrafts] = useState<DraftView[]>([]);
  const [report, setReport] = useState<ReportView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [edits, setEdits] = useState<
    Record<string, { title: string; content: string; category: string }>
  >({});

  const applyQueue = useCallback(
    (data: { clusters?: ClusterView[]; drafts?: DraftView[] }) => {
      setClusters(data.clusters ?? []);
      setDrafts(data.drafts ?? []);
      setEdits((previous) => {
        const next = { ...previous };
        for (const draft of data.drafts ?? []) {
          next[draft.id] ??= {
            title: draft.title,
            content: draft.content,
            category: draft.category,
          };
        }
        return next;
      });
    },
    [],
  );

  const fetchQueue = useCallback(async () => {
    const [gapsResponse, reportResponse] = await Promise.all([
      fetch("/api/knowledge/gaps?days=7", { cache: "no-store" }),
      fetch("/api/knowledge/owner-report", { cache: "no-store" }),
    ]);
    const gaps = await readApiJson<{
      clusters?: ClusterView[];
      drafts?: DraftView[];
    }>(gapsResponse);
    if (!gapsResponse.ok || !gaps.clusters) {
      throw new Error(mapUserFacingError(gaps, "تعذر تحميل فجوات المعرفة."));
    }
    const reportData = await readApiJson<{ report?: ReportView }>(
      reportResponse,
    );
    return {
      gaps,
      report:
        reportResponse.ok && reportData.report ? reportData.report : null,
    };
  }, []);

  const load = useCallback(async () => {
    const { gaps, report: nextReport } = await fetchQueue();
    applyQueue(gaps);
    if (nextReport) setReport(nextReport);
    setError(null);
  }, [applyQueue, fetchQueue]);

  useEffect(() => {
    let cancelled = false;
    fetchQueue()
      .then(({ gaps, report: nextReport }) => {
        if (cancelled) return;
        applyQueue(gaps);
        if (nextReport) setReport(nextReport);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setClusters(null);
        setError(
          err instanceof Error ? err.message : "تعذر تحميل فجوات المعرفة.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [applyQueue, fetchQueue]);

  async function review(draft: DraftView, action: "approve" | "reject") {
    const edit = edits[draft.id];
    setBusyId(draft.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/knowledge/gaps/drafts/${draft.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            action === "approve"
              ? {
                  action,
                  title: edit?.title ?? draft.title,
                  content: edit?.content ?? draft.content,
                  category: edit?.category ?? draft.category,
                }
              : { action },
          ),
        },
      );
      const data = await readApiJson<Record<string, unknown>>(response);
      if (!response.ok) {
        throw new Error(mapUserFacingError(data, "تعذر تنفيذ المراجعة."));
      }
      setNotice(
        action === "approve"
          ? "تم الاعتماد كمعلومة غير نشطة — راجعها وفعّلها من صفحة مراجعة المعلومات."
          : "تم رفض المسودة، ولن تُقترح من جديد لنفس السؤال.",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تنفيذ المراجعة.");
    } finally {
      setBusyId(null);
    }
  }

  if (clusters === null && !error) {
    return <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>;
  }

  return (
    <div className="space-y-5">
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert>{notice}</Alert> : null}

      <Card>
        <CardHeader>
          <CardTitle>أسئلة لم يجد لها الموظف إجابة (آخر 7 أيام)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {clusters && clusters.length === 0 ? (
            <EmptyState
              title="لا فجوات مسجلة"
              description="كل أسئلة العملاء وجدت إجابة في المعرفة هذا الأسبوع."
            />
          ) : (
            clusters?.map((cluster) => (
              <div
                key={cluster.clusterKey}
                className="flex flex-wrap items-center gap-2 rounded-xl border p-3"
              >
                <span className="font-bold">
                  {cluster.representativeQuestion}
                </span>
                <Badge>{cluster.volume} مرة</Badge>
                <Badge>{GAP_CAUSE_LABELS[cluster.cause]}</Badge>
                <span className="text-sm text-muted-foreground">
                  أولوية {cluster.priorityScore} — {cluster.causeReason}
                </span>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>مسودات معرفة بانتظار اعتمادك</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {drafts.length === 0 ? (
            <EmptyState
              title="لا مسودات معلقة"
              description="عند تكرار سؤال بلا إجابة ستظهر هنا مسودة تكتب إجابتها وتعتمدها."
            />
          ) : (
            drafts.map((draft) => {
              const edit = edits[draft.id] ?? {
                title: draft.title,
                content: draft.content,
                category: draft.category,
              };
              return (
                <div key={draft.id} className="space-y-3 rounded-xl border p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{draft.volume} مرة</Badge>
                    <Badge>{GAP_CAUSE_LABELS[draft.cause]}</Badge>
                    <span className="text-sm text-muted-foreground">
                      صياغات العملاء: {draft.aliases.join(" / ")}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`draft-title-${draft.id}`}>العنوان</Label>
                    <Input
                      id={`draft-title-${draft.id}`}
                      value={edit.title}
                      onChange={(event) =>
                        setEdits((previous) => ({
                          ...previous,
                          [draft.id]: { ...edit, title: event.target.value },
                        }))
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`draft-content-${draft.id}`}>
                      الإجابة الصحيحة (اكتبها بنفسك قبل الاعتماد)
                    </Label>
                    <Textarea
                      id={`draft-content-${draft.id}`}
                      rows={4}
                      value={edit.content}
                      onChange={(event) =>
                        setEdits((previous) => ({
                          ...previous,
                          [draft.id]: { ...edit, content: event.target.value },
                        }))
                      }
                    />
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <Label htmlFor={`draft-category-${draft.id}`}>
                        التصنيف
                      </Label>
                      <Select
                        id={`draft-category-${draft.id}`}
                        value={edit.category}
                        onChange={(event) =>
                          setEdits((previous) => ({
                            ...previous,
                            [draft.id]: {
                              ...edit,
                              category: event.target.value,
                            },
                          }))
                        }
                      >
                        {CATEGORY_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <Button
                      type="button"
                      disabled={busyId === draft.id}
                      onClick={() => void review(draft, "approve")}
                    >
                      اعتماد كمعلومة غير نشطة
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busyId === draft.id}
                      onClick={() => void review(draft, "reject")}
                    >
                      رفض
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>تقرير المالك الأسبوعي (توليد فقط، لا يُرسل)</CardTitle>
        </CardHeader>
        <CardContent>
          {report ? (
            <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-xl border p-4 text-sm leading-7">
              {report.markdown}
            </pre>
          ) : (
            <p className="text-sm text-muted-foreground">
              التقرير غير متاح حاليًا (قد تكون migration غير مطبقة بعد).
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
