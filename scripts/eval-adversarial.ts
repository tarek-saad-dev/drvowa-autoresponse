/**
 * Adversarial + ranking-factor measurement (synthetic fixture, no
 * client data, no external model): injection/false-promise/isolation
 * cases, expanded golden+adversarial retrieval, and each ranking
 * factor alone/combined. Writes
 * docs/eval/adversarial-measurement-2026-12-23.{md,json}.
 *
 * Usage: npm run eval:adversarial
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  renderAdversarialMarkdown,
  runAdversarialEval,
} from "../src/modules/ai/eval/adversarial-eval";
import {
  measureExpandedFactors,
  measureRankingCases,
  measureRecencySensitivity,
  renderRankingMarkdown,
} from "../src/modules/ai/eval/ranking-eval";
import {
  runGoldenHybridEval,
  runGoldenRetrievalEval,
} from "../src/modules/ai/eval/retrieval-eval";

async function main() {
  const adversarial = await runAdversarialEval();
  const lexical = runGoldenRetrievalEval();
  const hybrid = await runGoldenHybridEval({
    limit: 6, scoreGapRatio: 0, minKeywordScore: 1, minVectorSimilarity: 0.55,
  });
  const expanded = await measureExpandedFactors();
  const sensitivity = await measureRecencySensitivity();
  const rankingCases = await measureRankingCases();

  const md = [
    "# قياس عدائي وترتيب — ذاكرة درڤو (2026-12-23)",
    "",
    "Fixture تركيبية بالكامل، تضمين زائف حتمي: الأرقام تثبت آليات الاسترجاع/الحارس/السياج/العزل على الدليل اللفظي، ولا تثبت جودة Gemini أو طاعة النموذج للسياج — الطاعة تحتاج بوتًا حيًا على رقم اختبار.",
    "",
    "## المجموعة الذهبية الأصلية بعد التقوية",
    "",
    `- lexical: ${lexical.summary.pass}/${lexical.summary.measurable} صارم، فخاخ ${lexical.summary.traps.pass}/${lexical.summary.traps.total}، متوسط مسترجع ${lexical.summary.averageRetrievedCount.toFixed(2)} (قبل: 35/58، فخاخ 8/8)`,
    `- hybrid: ${hybrid.summary.pass}/${hybrid.summary.measurable} صارم، فخاخ ${hybrid.summary.traps.pass}/${hybrid.summary.traps.total}، متوسط مسترجع ${hybrid.summary.averageRetrievedCount.toFixed(2)} (قبل: 41/58، فخاخ 8/8)`,
    "",
    renderAdversarialMarkdown(adversarial),
    renderRankingMarkdown({ expanded, sensitivity, rankingCases }),
    "## قرار العوامل",
    "",
    "- **الحداثة مرفوضة افتراضيًا**: مكررة مع كسر تعادل updatedAt الحالي (R1 ناجح بدونها)، ومضرة عند تباين الأعمار (حساسية: فخاخ 16/16→13/16 عند 0.15→12/16 عند 0.30)، وتُلغي حماية الأهمية للسياسة القديمة في الإعداد المجتمع (R4).",
    "- **الأهمية وMemoryBank آليتهما مثبتة** على حالات مضبوطة (R2/R4 وR3/R6) وبلا تراجع عند غياب البيانات، لكن لا مصدر بيانات لهما في الإنتاج بعد (لا عمود أهمية/وصول)، فيبقيان opt-in حتى توجد البيانات؛ عندها تُفعّل الأهمية وحدها 0.15 أولًا لا المجتمع.",
    "- العوامل تعيد ترتيب أدلة اجتازت الامتناع فقط: لا تضيف عنصرًا بلا صلة (R5) ولا تحذف حقيقة صريحة (R6 ترتيب فقط).",
    "",
  ].join("\n");

  const outDir = resolve(process.cwd(), "docs/eval");
  mkdirSync(outDir, { recursive: true });
  const base = resolve(outDir, "adversarial-measurement-2026-12-23");
  writeFileSync(`${base}.md`, md, "utf8");
  writeFileSync(
    `${base}.json`,
    `${JSON.stringify(
      {
        adversarial: adversarial.summary,
        goldenLexical: lexical.summary,
        goldenHybrid: hybrid.summary,
        expanded,
        sensitivity,
        rankingCases,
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
