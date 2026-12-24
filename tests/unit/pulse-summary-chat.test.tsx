import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:()=>{}})}));
import { PulseOverview } from "@/components/dashboard/pulse/pulse-overview";
import { getPulseSummaryCopy, PulseSummaryChat } from "@/components/dashboard/pulse/pulse-summary-chat";
import type { PulseSnapshot } from "@/modules/pulse/report";

const snapshot: PulseSnapshot = {
  period: "month",
  start: "2026-10-31T22:00:00Z",
  end: "2026-11-30T22:00:00Z",
  conversations: 36,
  messages: 173,
  aiConversations: 20,
  eligible: 160,
  analyzed: 160,
  openFollowups: 15,
  pendingSignals: 3,
  needsAttentionFollowups: 8,
  handlingFollowups: 12,
  handlingSignals: 3,
  quotaBlockedFollowups: 0,
  categories: [],
  reviews: [],
};

describe("inline Pulse activity summary", () => {
  it("keeps the summary in the page flow instead of floating over content", () => {
    const html = renderToStaticMarkup(
      <PulseOverview data={snapshot} businessName="Cut Salon" businessId="business-1" />,
    );
    expect(html).toContain("ملخص الشهر");
    // PulseOverview is details under home's three big numbers now: no
    // repeated needs-reply hero or incoming/AI-handled stats.
    expect(html).toContain("تصعيدات مفتوحة الآن");
    expect(html).toContain("رسائل واردة خلال الشهر الحالي");
    expect(html).not.toContain("يحتاج رد منك الآن");
    expect(html).toContain("إيه اللي حصل الشهر ده؟");
    expect(html).not.toContain("<h1");
    expect(html).not.toContain("خلال الشهر الحالي وصلتك");
    expect(html).not.toContain('role="dialog"');
  });

  it("preserves the existing factual summary in the chat response", () => {
    const copy = getPulseSummaryCopy(snapshot, "month");
    expect(copy.question).toBe("إيه اللي حصل الشهر ده؟");
    expect(copy.summary).toContain("173 رسالة واردة");
    expect(copy.summary).toContain("36 محادثة");
    expect(copy.summary).toContain("11 متابعة");
    expect(copy.handling).toContain("15 متابعة");
    expect(copy.coverage).toContain("160 من 160");
  });

  it("adapts the prompt to the selected period and handles unavailable data", () => {
    expect(getPulseSummaryCopy(snapshot, "today").question).toBe("إيه اللي حصل النهارده؟");
    expect(getPulseSummaryCopy(snapshot, "yesterday").question).toBe("إيه اللي حصل أمس؟");
    const offlineMarkup = renderToStaticMarkup(
      <PulseOverview data={null} selectedPeriod="yesterday" businessName="Cut Salon" businessId="business-1" />,
    );
    expect(offlineMarkup).toContain("إيه اللي حصل أمس؟");
    expect(offlineMarkup).toContain('aria-current="page"');
    const fallback = getPulseSummaryCopy(null, "month");
    expect(fallback.summary).toContain("غير متاح");
    expect(fallback.coverage).toBeNull();
    const html = renderToStaticMarkup(<PulseSummaryChat data={null} period="today" businessName="Cut Salon" />);
    expect(html).toContain("إيه اللي حصل النهارده؟");
    expect(html).not.toContain('role="dialog"');
  });

  it("never renders as a fixed overlay covering the dashboard", () => {
    const html = renderToStaticMarkup(<PulseSummaryChat data={snapshot} period="month" businessName="Cut Salon" />);
    expect(html).not.toContain("fixed");
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("إيه اللي حصل الشهر ده؟");
  });
});
