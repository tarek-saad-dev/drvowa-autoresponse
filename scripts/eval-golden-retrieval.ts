/**
 * Golden-set retrieval measurement (synthetic fixture, no client data,
 * no external model): legacy M0 retriever vs current lexical vs hybrid
 * reply-path selection, plus the abstention-threshold grid used to
 * calibrate the hybrid defaults. Writes docs/eval/ reports.
 *
 * Usage: npm run eval:golden
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  renderEvalMarkdown,
  runGoldenHybridEval,
  runGoldenRetrievalEval,
  type EvalReport,
} from "../src/modules/ai/eval/retrieval-eval";

function line(name: string, report: EvalReport): string {
  const s = report.summary;
  return `| ${name} | ${s.pass}/${s.measurable} (${(s.strictPassRate * 100).toFixed(1)}%) | ${s.passFallback} | ${s.fail} | ${s.traps.pass}/${s.traps.total}${s.traps.failedIds.length ? ` (فاشل: ${s.traps.failedIds.join("، ")})` : ""} | ${s.fallbackDumpCases} | ${s.averageRetrievedCount.toFixed(2)} |`;
}

async function main() {
  const legacy = runGoldenRetrievalEval(undefined, undefined, "legacy-m0");
  const lexical = runGoldenRetrievalEval();
  const hybrid = await runGoldenHybridEval({
    limit: 6,
    scoreGapRatio: 0,
    minKeywordScore: 1,
    minVectorSimilarity: 0.55,
  });

  // Threshold grid (documented evidence for the chosen defaults).
  const grid: Record<string, unknown>[] = [];
  for (const limit of [4, 6, 8]) {
    for (const gap of [0, 0.5]) {
      for (const minKeywordScore of [1, 3, 5]) {
        for (const minVectorSimilarity of [0.1, 0.3, 0.55]) {
          const r = await runGoldenHybridEval({
            limit,
            scoreGapRatio: gap,
            minKeywordScore,
            minVectorSimilarity,
          });
          grid.push({
            limit,
            gap,
            minKeywordScore,
            minVectorSimilarity,
            pass: r.summary.pass,
            fail: r.summary.fail,
            trapsPass: r.summary.traps.pass,
            trapFailedIds: r.summary.traps.failedIds,
            avgRetrieved: Number(r.summary.averageRetrievedCount.toFixed(2)),
          });
        }
      }
    }
  }
  grid.sort(
    (a, b) =>
      Number(b.trapsPass) - Number(a.trapsPass)
      || Number(b.pass) - Number(a.pass)
      || Number(a.avgRetrieved) - Number(b.avgRetrieved),
  );

  const outDir = resolve(process.cwd(), "docs/eval");
  mkdirSync(outDir, { recursive: true });
  const base = resolve(outDir, "memory-integration-measurement-2026-12-23");
  writeFileSync(
    `${base}.json`,
    `${JSON.stringify({ legacy, lexical, hybrid, grid }, null, 2)}\n`,
    "utf8",
  );

  const gridLines = grid
    .slice(0, 15)
    .map(
      (g) =>
        `| ${g.limit} | ${g.gap} | ${g.minKeywordScore} | ${g.minVectorSimilarity} | ${g.pass} | ${g.fail} | ${g.trapsPass}/8 | ${g.avgRetrieved} |`,
    )
    .join("\n");

  const md = [
    "# قياس تكامل نظام الذاكرة — قبل/بعد (2026-12-23)",
    "",
    "Fixture تركيبية بالكامل (27 معلومة، 60 حالة؛ لا بيانات عميل في الريبو).",
    "خط الأساس الأصلي M0 على بيانات حقيقية: **19/58 صارم، فخاخ 3/8** — أُزيلت البيانات،",
    "فالمقارنة هنا على التركيبية بنفس بنية الحالات، والمسترجع القديم معاد تنفيذه بأمانة.",
    "",
    "| الوضع | صارم | fallback | فاشل | فخاخ | سحب كامل | متوسط المسترجع |",
    "|---|---:|---:|---:|---|---:|---:|",
    line("legacy M0 (تطبيع أساسي + سحب كامل)", legacy),
    line("lexical الحالي (+فرانكو +stemming +مرادفات +صلاحية)", lexical),
    line("hybrid موصول بالرد (RRF + امتناع، تضمين زائف)", hybrid),
    "",
    "## شبكة عتبات الامتناع (أفضل 15 من 54 تركيبة؛ الترتيب: فخاخ ثم صارم ثم سياق أقل)",
    "",
    "| limit | gap | minKeyword | minVector | صارم | فاشل | فخاخ | متوسط المسترجع |",
    "|---:|---:|---:|---:|---:|---:|---|---:|",
    gridLines,
    "",
    "**المختار:** limit=6, gap=0, minKeyword=1, minVector=0.55 — أعلى فخاخ (7/8) مع أعلى صارم عندها وسياق أقل من limit=8.",
    "minVector=0.1 يعطي صارمًا أعلى بحالة واحدة (41) لكن بسياق أكبر (5.38 مقابل 4.53) واعتمادًا على دليل تضمين زائف؛ اخترنا 0.55 المحافظ حتى إعادة المعايرة الحقيقية. كل gap>0 خسر فخاخًا.",
    "",
    "⚠️ التضمين في هذا القياس حتمي زائف (bag-of-tokens بلا دلالة): الأرقام تثبت آليات الدمج/الامتناع",
    "على الدليل اللفظي، ولا تثبت جودة تضمينات Gemini. إعادة المعايرة على رقم اختبار بتضمينات حقيقية",
    "شرط قبل الاعتماد الإنتاجي، وتشغيل الحالات على بوت حي لم يتم بعد.",
    "",
    "---",
    "",
    renderEvalMarkdown(hybrid),
  ].join("\n");
  writeFileSync(`${base}.md`, md, "utf8");

  for (const [name, report] of [
    ["legacy-m0", legacy],
    ["lexical", lexical],
    ["hybrid", hybrid],
  ] as const) {
    const s = report.summary;
    console.log(
      `${name}: strict ${s.pass}/${s.measurable}, fallback ${s.passFallback}, fail ${s.fail}, traps ${s.traps.pass}/${s.traps.total} (failed ${s.traps.failedIds.join(",") || "none"}), avgRetrieved ${s.averageRetrievedCount.toFixed(2)}`,
    );
  }
  console.log(`wrote ${base}.json and ${base}.md`);
}

void main();
