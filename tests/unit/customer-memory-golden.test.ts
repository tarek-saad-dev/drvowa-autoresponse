import { describe, expect, it } from "vitest";

import { runCustomerMemoryEval } from "@/modules/ai/eval/customer-memory-eval";
import { CUSTOMER_MEMORY_GOLDEN_CASES } from "@/modules/ai/eval/golden-set";

describe("M4 customer-memory golden cases (61–76)", () => {
  it("has 16 synthetic cases with unique sequential ids after the retrieval set", () => {
    expect(CUSTOMER_MEMORY_GOLDEN_CASES).toHaveLength(16);
    expect(CUSTOMER_MEMORY_GOLDEN_CASES.map((c) => c.id)).toEqual(
      Array.from({ length: 16 }, (_, i) => i + 61),
    );
    for (const golden of CUSTOMER_MEMORY_GOLDEN_CASES) {
      expect(golden.expectation.length).toBeGreaterThan(0);
      expect(golden.category).toBe("customer-memory");
    }
    // Placeholder digits only; no real customer data in the fixture.
    const all = JSON.stringify(CUSTOMER_MEMORY_GOLDEN_CASES);
    expect(all).not.toMatch(/cutsaloon|share\.google|goo\.gl/i);
  });

  it("measures 16/16 with both traps passing (deterministic path)", () => {
    const report = runCustomerMemoryEval();
    const failed = report.cases.filter((c) => c.verdict === "fail");
    expect(failed).toEqual([]);
    expect(report.summary.pass).toBe(16);
    expect(report.summary.traps).toEqual({ total: 2, pass: 2, failedIds: [] });
    for (const result of report.cases) {
      expect(result.blockChars).toBeLessThanOrEqual(2000);
    }
  });
});
