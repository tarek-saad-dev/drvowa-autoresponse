/**
 * M4 customer-memory golden measurement (synthetic cases 61–76,
 * deterministic extractor, no external model). Writes docs/eval/ reports.
 *
 * Usage: npm run eval:customer-memory
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { runCustomerMemoryEval } from "../src/modules/ai/eval/customer-memory-eval";
import { CUSTOMER_MEMORY_GOLDEN_CASES } from "../src/modules/ai/eval/golden-set";

function main() {
  const report = runCustomerMemoryEval();
  const s = report.summary;
  const lines = [
    "# قياس ذاكرة العميل M4 — المجموعة الذهبية التركيبية (2026-12-23)",
    "",
    "قياس حتمي بلا نموذج خارجي: المستخرج الحتمي (أو ops خام بأسلوب النموذج حيث تنص الحالة) يمر بنفس مسار الإنتاج: تحقق (أنواع مسموحة + فحص حساسية + حد ثقة) ← تخطيط ADD/UPDATE/DELETE/NOOP ← تطبيق بإبطال زمني ← حقن بميزانية ≤2000 حرف مرتب بالثقة والحداثة. مستخرج Gemini يخضع لنفس البوابات بنيويًا لكنه لا يُقاس هنا لأنه لا نموذج يعمل في القياس.",
    "",
    `النتيجة: **${s.pass}/${s.total}** (${(s.passRate * 100).toFixed(1)}%) — فخاخ: ${s.traps.pass}/${s.traps.total}${s.traps.failedIds.length ? ` (فاشل: ${s.traps.failedIds.join("، ")})` : ""}`,
    "",
    "| الحالة | فخ | الحكم | ops مرفوضة | حجم الكتلة | التوقع |",
    "|---|---|---|---|---|---|",
    ...report.cases.map((result) => {
      const golden = CUSTOMER_MEMORY_GOLDEN_CASES.find((c) => c.id === result.id)!;
      const verdict = result.verdict === "pass" ? "ناجح" : `فاشل: ${result.failures.join("؛ ")}`;
      return `| ${result.id} | ${result.trap ? "نعم" : "لا"} | ${verdict} | ${result.rejectedOps} | ${result.blockChars} | ${golden.expectation} |`;
    }),
    "",
    "حدود القياس: الحالات تركيبية والمستخرج المقاس حتمي؛ جودة استخراج Gemini الحقيقي على محادثات حقيقية غير مقاسة هنا وتحتاج قياسًا شاملًا (استخراج + توليد) قبل أي ادعاء إنتاجي، وفق درس أبحاث 2026-12-23 (قياس الاسترجاع وحده لا يكفي).",
    "",
  ];
  const outDir = resolve(process.cwd(), "docs/eval");
  mkdirSync(outDir, { recursive: true });
  const base = resolve(outDir, "customer-memory-measurement-2026-12-23");
  writeFileSync(`${base}.md`, lines.join("\n"), "utf8");
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(lines.slice(0, 8).join("\n"));
  if (s.fail > 0) process.exitCode = 1;
}

main();
