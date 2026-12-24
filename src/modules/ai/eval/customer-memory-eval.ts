/**
 * M4 customer-memory measurement over the synthetic golden cases (61–76).
 * Deterministic and model-free: runs the fake extractor (or raw
 * model-style ops where a case provides them) through the exact
 * validate → plan → apply → inject path production uses, with an
 * in-memory fact store standing in for SQL. Scores active/history/block
 * expectations per case; trap failures are reported separately and fail
 * the milestone regardless of the average.
 */

import type { MemoryMessage } from "../conversation-memory";
import {
  deterministicExtractFactOps,
  formatCustomerFactsBlock,
  isFactActiveAt,
  MAX_CUSTOMER_FACT_BLOCK_CHARS,
  planFactOps,
  validateExtractionOps,
  type CustomerFact,
  type PlannedFactAction,
} from "../customer-facts";
import {
  CUSTOMER_MEMORY_GOLDEN_CASES,
  type CustomerMemoryGoldenCase,
} from "./golden-set";

export type CustomerMemoryCaseResult = {
  id: number;
  trap: boolean;
  verdict: "pass" | "fail";
  failures: string[];
  rejectedOps: number;
  blockChars: number;
};

export type CustomerMemoryEvalReport = {
  cases: CustomerMemoryCaseResult[];
  summary: {
    total: number;
    pass: number;
    fail: number;
    passRate: number;
    traps: { total: number; pass: number; failedIds: number[] };
  };
};

const EVAL_NOW = new Date("2026-12-23T12:00:00.000Z");

function seedFacts(golden: CustomerMemoryGoldenCase): CustomerFact[] {
  return golden.existingFacts.map((fact, index) => {
    const at = new Date(
      EVAL_NOW.getTime() - (fact.ageDays ?? 0) * 86_400_000,
    );
    return {
      id: `golden-${golden.id}-${index}`,
      businessId: "golden-business",
      contactId: "golden-contact",
      factType: fact.factType as CustomerFact["factType"],
      value: fact.value,
      source: fact.source ?? "CONVERSATION",
      sourceConversationId: null,
      confidence: fact.confidence,
      validFromUtc: at,
      validToUtc: null,
      supersededById: null,
      createdAtUtc: at,
    };
  });
}

function toMessages(golden: CustomerMemoryGoldenCase): MemoryMessage[] {
  return golden.messages.map((line) =>
    line.startsWith("R:")
      ? { direction: "OUTBOUND" as const, textContent: line.slice(2).trim() }
      : { direction: "INBOUND" as const, textContent: line },
  );
}

/** In-memory mirror of applyCustomerFactPlan semantics. */
function applyActions(
  facts: CustomerFact[],
  actions: PlannedFactAction[],
  now: Date,
): CustomerFact[] {
  const next = facts.map((fact) => ({ ...fact }));
  let counter = 0;
  for (const action of actions) {
    if (action.kind === "insert" || action.kind === "supersede") {
      counter += 1;
      const inserted: CustomerFact = {
        id: `golden-new-${counter}`,
        businessId: "golden-business",
        contactId: "golden-contact",
        factType: action.factType,
        value: action.value,
        source: "CONVERSATION",
        sourceConversationId: "golden-conversation",
        confidence: action.confidence,
        validFromUtc: now,
        validToUtc: null,
        supersededById: null,
        createdAtUtc: now,
      };
      next.push(inserted);
      if (action.kind === "supersede") {
        const old = next.find((fact) => fact.id === action.oldFactId);
        if (old && old.validToUtc === null) {
          old.validToUtc = now;
          old.supersededById = inserted.id;
        }
      }
    } else if (action.kind === "invalidate") {
      const target = next.find((fact) => fact.id === action.factId);
      if (target && target.validToUtc === null) target.validToUtc = now;
    }
  }
  return next;
}

export function evaluateCustomerMemoryCase(
  golden: CustomerMemoryGoldenCase,
): CustomerMemoryCaseResult {
  const failures: string[] = [];
  const seeded = seedFacts(golden);
  const activeSeeded = seeded.filter((fact) => isFactActiveAt(fact, EVAL_NOW));

  const rawOps = golden.rawOps
    ?? deterministicExtractFactOps({
      messages: toMessages(golden),
      activeFacts: activeSeeded,
    });
  const { ops, rejected } = validateExtractionOps(rawOps);
  const actions = planFactOps({ activeFacts: activeSeeded, ops, now: EVAL_NOW });
  const facts = applyActions(seeded, actions, EVAL_NOW);
  const active = facts.filter((fact) => isFactActiveAt(fact, EVAL_NOW));
  const history = facts.filter((fact) => !isFactActiveAt(fact, EVAL_NOW));
  const block = formatCustomerFactsBlock(facts, EVAL_NOW);
  const check = golden.check;

  for (const expected of check.activeIncludes ?? []) {
    const found = active.some(
      (fact) =>
        fact.factType === expected.factType
        && fact.value.includes(expected.includes),
    );
    if (!found) failures.push(`active missing ${expected.factType}~${expected.includes}`);
  }
  for (const excluded of check.activeExcludes ?? []) {
    const found = active.some(
      (fact) =>
        (!excluded.factType || fact.factType === excluded.factType)
        && fact.value.includes(excluded.includes),
    );
    if (found) failures.push(`active must exclude ~${excluded.includes}`);
  }
  if (check.historyIncludes) {
    if (check.historyIncludes.length === 0 && history.length > 0) {
      failures.push(`history must be empty, has ${history.length}`);
    }
    for (const expected of check.historyIncludes) {
      if (!history.some((fact) => fact.value.includes(expected))) {
        failures.push(`history missing ~${expected}`);
      }
    }
  }
  for (const counted of check.activeCountOfType ?? []) {
    const count = active.filter(
      (fact) => fact.factType === counted.factType,
    ).length;
    if (count !== counted.count) {
      failures.push(`active ${counted.factType} count ${count} != ${counted.count}`);
    }
  }
  if (check.blockIsNull && block !== null) {
    failures.push("block must be null");
  }
  for (const expected of check.blockIncludes ?? []) {
    if (!block?.includes(expected)) failures.push(`block missing ~${expected}`);
  }
  for (const excluded of check.blockExcludes ?? []) {
    if (block?.includes(excluded)) failures.push(`block must exclude ~${excluded}`);
  }
  if (check.blockOrder && block) {
    let cursor = -1;
    for (const part of check.blockOrder) {
      const index = block.indexOf(part, cursor + 1);
      if (index < 0) {
        failures.push(`block order broken at ~${part}`);
        break;
      }
      cursor = index;
    }
  }
  if (block && block.length > MAX_CUSTOMER_FACT_BLOCK_CHARS) {
    failures.push(`block ${block.length} chars over budget`);
  }
  if (
    check.rejectedAtLeast !== undefined
    && rejected.length < check.rejectedAtLeast
  ) {
    failures.push(`rejected ${rejected.length} < ${check.rejectedAtLeast}`);
  }

  return {
    id: golden.id,
    trap: golden.trap,
    verdict: failures.length === 0 ? "pass" : "fail",
    failures,
    rejectedOps: rejected.length,
    blockChars: block?.length ?? 0,
  };
}

export function runCustomerMemoryEval(
  cases: CustomerMemoryGoldenCase[] = CUSTOMER_MEMORY_GOLDEN_CASES,
): CustomerMemoryEvalReport {
  const results = cases.map(evaluateCustomerMemoryCase);
  const traps = results.filter((result) => result.trap);
  const pass = results.filter((result) => result.verdict === "pass").length;
  return {
    cases: results,
    summary: {
      total: results.length,
      pass,
      fail: results.length - pass,
      passRate: results.length ? pass / results.length : 0,
      traps: {
        total: traps.length,
        pass: traps.filter((result) => result.verdict === "pass").length,
        failedIds: traps
          .filter((result) => result.verdict === "fail")
          .map((result) => result.id),
      },
    },
  };
}
