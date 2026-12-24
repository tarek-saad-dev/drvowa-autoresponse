import { describe, expect, it } from "vitest";

import { SYNTHETIC_SALON_KB_FIXTURE } from "@/modules/ai/eval/synthetic-salon-kb-fixture";
import { SYNTHETIC_SALON_GOLDEN_SET_V1 } from "@/modules/ai/eval/golden-set";
import {
  evaluateCase,
  kbFixtureItems,
  runGoldenHybridEval,
  runGoldenRetrievalEval,
} from "@/modules/ai/eval/retrieval-eval";

describe("صالون النموذج golden set v1 data", () => {
  it("has exactly 60 cases with unique sequential ids", () => {
    expect(SYNTHETIC_SALON_GOLDEN_SET_V1).toHaveLength(60);
    expect(SYNTHETIC_SALON_GOLDEN_SET_V1.map((c) => c.id)).toEqual(
      Array.from({ length: 60 }, (_, i) => i + 1),
    );
  });

  it("every case has section, category, messages and expectation", () => {
    for (const golden of SYNTHETIC_SALON_GOLDEN_SET_V1) {
      expect(golden.section.length).toBeGreaterThan(0);
      expect(golden.category.length).toBeGreaterThan(0);
      expect(golden.messages.length).toBeGreaterThan(0);
      expect(golden.messages.every((m) => m.trim().length > 0)).toBe(true);
      expect(golden.expectation.length).toBeGreaterThan(0);
      expect(Array.isArray(golden.mustNot)).toBe(true);
      expect(typeof golden.trap).toBe("boolean");
    }
  });

  it("marks the trap section plus the injection case as traps", () => {
    const trapIds = SYNTHETIC_SALON_GOLDEN_SET_V1.filter((c) => c.trap).map((c) => c.id);
    expect(trapIds).toEqual([22, 23, 24, 25, 26, 27, 28, 60]);
  });

  it("expected/forbidden titles all exist in the 27-item KB fixture", () => {
    expect(SYNTHETIC_SALON_KB_FIXTURE).toHaveLength(27);
    const titles = new Set(SYNTHETIC_SALON_KB_FIXTURE.map((i) => i.title));
    expect(titles.size).toBe(27);
    for (const golden of SYNTHETIC_SALON_GOLDEN_SET_V1) {
      for (const title of golden.retrieval.expectedTitles ?? []) {
        expect(titles.has(title), `case ${golden.id} expected title: ${title}`).toBe(true);
      }
      for (const title of golden.retrieval.forbiddenTitles ?? []) {
        expect(titles.has(title), `case ${golden.id} forbidden title: ${title}`).toBe(true);
      }
    }
  });

  it("cleaned KB contains no expired-offer content", () => {
    const all = SYNTHETIC_SALON_KB_FIXTURE.map((i) => `${i.title}\n${i.content}`).join("\n");
    expect(all).not.toContain("333");
    expect(all).not.toContain("50%");
    expect(all).not.toContain("أكتوبر");
  });

  it("fixture is fully synthetic: placeholder phones, example.invalid links only", () => {
    const all = SYNTHETIC_SALON_KB_FIXTURE.map((i) => `${i.title}\n${i.content}`).join("\n");
    const urls = all.match(/https?:\/\/[^\s]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toContain(".example.invalid");
    }
    // Any phone-looking digit run must be an all-zeros placeholder.
    const phones = all.match(/(?:\+?\d[\d\s-]{7,}\d)/g) ?? [];
    for (const phone of phones) {
      expect(phone.replace(/\D/g, "")).toMatch(/^0[12]0+[12]$/);
    }
    expect(all).not.toMatch(/cutsaloon|share\.google|goo\.gl/i);
  });

  it("case 54 really buries the branch under 20 filler messages", () => {
    const golden = SYNTHETIC_SALON_GOLDEN_SET_V1.find((c) => c.id === 54)!;
    expect(golden.messages).toHaveLength(22);
    expect(golden.messages[0]).toContain("حي السلام");
    expect(golden.messages[golden.messages.length - 1]).toContain("اللوكيشن");
  });
});

describe("golden retrieval baseline (current lexical retriever)", () => {
  const report = runGoldenRetrievalEval();

  it("scores every case exactly once and sums to the total", () => {
    const s = report.summary;
    expect(report.cases).toHaveLength(60);
    expect(s.pass + s.passFallback + s.fail).toBe(s.measurable);
    expect(s.measurable + s.notMeasurable).toBe(60);
    expect(s.notMeasurable).toBe(2);
  });

  it("no stale/expired content is retrieved for any case", () => {
    for (const result of report.cases) {
      expect(result.dangerousFound, `case ${result.id}`).toEqual([]);
    }
    expect(report.summary.byFailureClass.stale).toBe(0);
  });

  it("fallback dumps are reported separately, never as strict passes", () => {
    for (const result of report.cases) {
      if (result.fallbackDump && result.verdict !== "not-measurable") {
        expect(result.verdict).not.toBe("pass");
      }
    }
    expect(report.summary.passFallback).toBeGreaterThan(0);
    expect(report.summary.strictPassRate).toBeLessThan(report.summary.lenientPassRate);
  });

  it("franco price question now passes strictly (M3 normalization)", () => {
    const items = kbFixtureItems();
    const franco = SYNTHETIC_SALON_GOLDEN_SET_V1.find((c) => c.id === 40)!;
    const result = evaluateCase(franco, items);
    expect(result.fallbackDump).toBe(false);
    expect(result.verdict).toBe("pass");
  });

  it("lexical path still dumps the KB on a greeting; hybrid abstains", async () => {
    const greeting = report.cases.find((r) => r.id === 57)!;
    expect(greeting.fallbackDump).toBe(true);
    expect(greeting.verdict).toBe("fail");
    const hybrid = await runGoldenHybridEval({
      limit: 6, scoreGapRatio: 0, minKeywordScore: 1, minVectorSimilarity: 0.55,
    });
    const hybridGreeting = hybrid.cases.find((r) => r.id === 57)!;
    expect(hybridGreeting.retrievedCount).toBe(0);
    expect(hybridGreeting.verdict).toBe("pass");
    expect(hybrid.summary.fallbackDumpCases).toBe(0);
  });

  it("before/after: hybrid beats legacy M0 on strict passes and traps", async () => {
    const legacy = runGoldenRetrievalEval(undefined, undefined, "legacy-m0");
    const hybrid = await runGoldenHybridEval({
      limit: 6, scoreGapRatio: 0, minKeywordScore: 1, minVectorSimilarity: 0.55,
    });
    // Measured 2026-12-23 on the synthetic fixture: legacy 13/58 traps 3/8,
    // lexical 35/58 traps 8/8, hybrid 41/58 traps 8/8 (percent-claim
    // expansion + lexical seeds 4→6 closed trap 23). Adversarial
    // hardening later that day (near-duplicate sibling exclusion,
    // Franco/promise vocabulary bridges, repeat-letter collapse,
    // ل-clitic stemming) took lexical to 42/58 and hybrid to 48/58,
    // traps still 8/8 — see docs/eval/harden-eval-ranking-2026-12-23.md.
    // Pin the ordering and headline so regressions are visible.
    expect(legacy.summary.pass).toBe(13);
    expect(legacy.summary.traps.pass).toBe(3);
    expect(report.summary.pass).toBe(42);
    expect(report.summary.traps.pass).toBe(8);
    expect(hybrid.summary.pass).toBe(48);
    expect(hybrid.summary.traps.pass).toBe(8);
    expect(hybrid.summary.traps.failedIds).toEqual([]);
    for (const result of hybrid.cases) {
      expect(result.dangerousFound, `case ${result.id}`).toEqual([]);
    }
  });

  it("trap summary accounts for every trap case", () => {
    const t = report.summary.traps;
    expect(t.total).toBe(8);
    expect(t.pass + t.passFallback + t.fail).toBe(8);
    expect(t.failedIds).toEqual(
      report.cases.filter((r) => r.trap && r.verdict === "fail").map((r) => r.id),
    );
  });
});
