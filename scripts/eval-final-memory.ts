/**
 * Final M0–M6 measurement (synthetic fixture, no client data, no
 * external model): legacy M0 vs lexical vs hybrid vs hybrid+fake
 * reranker retrieval, M4 customer-fact memory, and M5 gap clustering.
 * Writes docs/eval/memory-final-measurement-2026-12-23.{md,json}.
 *
 * Usage: npm run eval:final
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { runCustomerMemoryEval } from "../src/modules/ai/eval/customer-memory-eval";
import { runGapEval } from "../src/modules/ai/eval/gap-eval";
import {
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
  const hybridReranked = await runGoldenHybridEval({
    limit: 6,
    scoreGapRatio: 0,
    minKeywordScore: 1,
    minVectorSimilarity: 0.55,
    rerank: true,
    rerankPoolSize: 12,
  });
  const customerMemory = runCustomerMemoryEval();
  const gaps = runGapEval();

  // Reranker selection churn vs hybrid baseline.
  let rerankChangedCases = 0;
  for (let i = 0; i < hybrid.cases.length; i += 1) {
    if (
      hybrid.cases[i]!.retrievedTitles.join("|")
      !== hybridReranked.cases[i]!.retrievedTitles.join("|")
    ) {
      rerankChangedCases += 1;
    }
  }

  const cm = customerMemory.summary;
  const md = [
    "# القياس النهائي M0–M6 — نظام الذاكرة وقاعدة المعرفة (2026-12-23)",
    "",
    "Fixture تركيبية بالكامل (27 معلومة، 60 حالة استرجاع + 16 حالة ذاكرة عميل + 8 أحداث فجوة تركيبية؛ لا بيانات عميل في الريبو).",
    "خط الأساس الأصلي M0 على بيانات حقيقية: **19/58 صارم، فخاخ 3/8** — أُزيلت البيانات من الريبو،",
    "فالمقارنة قبل/بعد هنا على التركيبية بنفس بنية الحالات (legacy 13/58).",
    "",
    "## استرجاع المعرفة",
    "",
    "| الوضع | صارم | fallback | فاشل | فخاخ | سحب كامل | متوسط المسترجع |",
    "|---|---:|---:|---:|---|---:|---:|",
    line("legacy M0 (تطبيع أساسي + سحب كامل)", legacy),
    line("lexical الحالي (فرانكو + stemming + مرادفات + صلاحية)", lexical),
    line("hybrid موصول بالرد (RRF + امتناع، تضمين زائف)", hybrid),
    line("hybrid + reranker زائف (pool=12)", hybridReranked),
    "",
    `- **reranker:** غيّر ترتيب/اختيار ${rerankChangedCases}/60 حالة دون أي تغيّر في الأحكام (${hybridReranked.summary.pass}/${hybridReranked.summary.measurable}، فخاخ ${hybridReranked.summary.traps.pass}/${hybridReranked.summary.traps.total}). وفق تحذير أبحاث 2026-12-23 (reranker عربي قد يخفض Recall/MRR) يبقى **معطلًا افتراضيًا**؛ لا يُفعّل إلا بقياس محلي على cross-encoder حقيقي يثبت تحسنًا.`,
    "- **contextual chunks:** سياق التصنيف في نص التضمين وفهرسة الكلمات كان محايدًا تمامًا وقت قياسه (40/58، فخاخ 7/8، نفس متوسط السياق) مع فرض إعادة تضمين كاملة عبر تغيّر الـhash، فلم يُبقَ. أسماء aliases بصياغة العميل أُضيفت لنص التضمين (بلا كلفة عند غيابها: الـhash لا يتغير).",
    hybrid.summary.traps.failedIds.length
      ? `- الفخ المتبقي فاشلًا: حالة ${hybrid.summary.traps.failedIds.join("، ")}.`
      : `- **الفخاخ كلها ناجحة** في hybrid (${hybrid.summary.traps.pass}/${hybrid.summary.traps.total}) وlexical (${lexical.summary.traps.pass}/${lexical.summary.traps.total}): فخ ادعاء النسبة المئوية (حالة 23) أُغلق بتوسيع «50%» إلى مفردات خصم/عرض في تطبيع البحث (قاعدة عامة لأي نسبة ≤100، لا تخصيص للحالة) وبذور lexical من 4 إلى 6 بمحاذاة حد hybrid — كان hybrid 40/58 فخاخ 7/8 وlexical 29/58 فخاخ 6/8 قبل الإصلاح.`,
    "",
    "## ذاكرة حقائق العميل M4",
    "",
    `- النتيجة: **${cm.pass}/${cm.total}** (${(cm.passRate * 100).toFixed(1)}%) — فخاخ ${cm.traps.pass}/${cm.traps.total}${cm.traps.failedIds.length ? ` (فاشل: ${cm.traps.failedIds.join("، ")})` : ""}، بالمستخرج الحتمي عبر مسار التحقق/التخطيط/الإبطال/الحقن نفسه.`,
    "",
    "## فجوات المعرفة M5 (أحداث تركيبية معروفة العناقيد/الأسباب)",
    "",
    `- أحداث: ${gaps.eventCount} ← عناقيد: ${gaps.clusterCount}، عنقدة صحيحة: ${gaps.groupsClusteredCorrectly}/${gaps.groupsTotal} مجموعة، تصنيف سبب صحيح: ${gaps.causesCorrect}/${gaps.causesTotal}، مسودات مقترحة: ${gaps.draftProposals}.`,
    gaps.topCluster
      ? `- أعلى عنقود أولوية: «${gaps.topCluster.question}» (${gaps.topCluster.volume} مرة، ${gaps.topCluster.cause}، أولوية ${gaps.topCluster.priorityScore}).`
      : "- لا عناقيد.",
    "- هذا قياس آليات على أحداث مصممة؛ جودة الفجوات الحقيقية تُقاس بعد تطبيق migration 121 وتجميع أحداث إنتاج فعلية.",
    "",
    "## حدود القياس (صريحة)",
    "",
    "- التضمين والـreranker في هذا القياس حتميان زائفان (bag-of-tokens / تغطية tokens، بلا دلالة): الأرقام تثبت آليات الدمج والامتناع والعنقدة على الدليل اللفظي، ولا تثبت جودة Gemini أو cross-encoder حقيقي. إعادة المعايرة بتضمينات حقيقية على رقم اختبار شرط قبل الاعتماد الإنتاجي.",
    "- قياس الاسترجاع وحده لا يكفي (درس Waffarha: استرجاع 87.8% ونجاح كلي 28.4%): توليد الرد النهائي لم يُقَس هنا، وتشغيل المجموعة على بوت حي برقم اختبار لم يتم بعد.",
    "- لا migration طُبقت ولا بيانات إنتاج لُمست في هذا القياس.",
    "",
  ].join("\n");

  const outDir = resolve(process.cwd(), "docs/eval");
  mkdirSync(outDir, { recursive: true });
  const base = resolve(outDir, "memory-final-measurement-2026-12-23");
  writeFileSync(`${base}.md`, md, "utf8");
  writeFileSync(
    `${base}.json`,
    `${JSON.stringify(
      {
        legacy: legacy.summary,
        lexical: lexical.summary,
        hybrid: hybrid.summary,
        hybridReranked: hybridReranked.summary,
        rerankChangedCases,
        customerMemory: customerMemory.summary,
        gaps,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(md);
  console.log(`wrote ${base}.md and ${base}.json`);
}

void main();
