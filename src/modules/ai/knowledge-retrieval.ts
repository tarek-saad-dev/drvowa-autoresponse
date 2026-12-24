import type { KnowledgeItem, Message } from "@/types/domain";

import { normalizeForSearch, tokenize } from "@/modules/knowledge-ai/normalize";
import { filterCurrentlyValidKnowledge } from "@/modules/knowledge/validity";

const DEFAULT_MAX_CHARS = 12_000;
/**
 * Lexical seeds before topic expansion. Raised 4→6 (2026-12-23,
 * docs/eval): with 4, near-duplicate branch/review items sharing title
 * tokens filled every seed and crowded out the protective pricing
 * policy on discount-claim questions (golden trap 23). 6 aligns the
 * lexical fallback with the hybrid reply limit; measured on the golden
 * set it took lexical 30/58→35/58, traps 7/8→8/8, no verdict
 * regressions, at +1.37 average retrieved items in fallback mode only
 * (the maxChars budget still caps the context).
 */
const MAX_SEEDS = 6;

const STOP_WORDS = new Set([
  "انا", "انت", "هو", "هي", "في", "من", "على", "عن", "لو", "ولا", "او",
  "عاوز", "عايز", "محتاج", "ممكن", "ايه", "إيه", "ده", "دي", "دا", "هل",
  "the", "a", "an", "is", "are", "do", "does", "i", "you", "what", "how",
]);

const FALLBACK_CATEGORY_ORDER = [
  "ABOUT",
  "SERVICE",
  "FAQ",
  "POLICY",
  "LOCATION_INFO",
  "CUSTOM",
] as const;

function meaningfulTokens(input: string): string[] {
  return tokenize(input).filter((token) => !STOP_WORDS.has(token));
}

/** Query tokens after normalization + stop-word removal (hybrid search). */
export function meaningfulQueryTokens(input: string): string[] {
  return meaningfulTokens(input);
}

function overlapCount(query: Set<string>, text: string): number {
  let count = 0;
  for (const token of new Set(meaningfulTokens(text))) {
    if (query.has(token)) count += 1;
  }
  return count;
}

/** Last-4 inbound messages joined — the retrieval query for a reply. */
export function latestCustomerQuery(
  messages: Array<Pick<Message, "direction" | "textContent" | "createdAtUtc">>,
): string {
  const recentInbound = messages
    .filter((message) => message.direction === "INBOUND" && message.textContent?.trim())
    .slice(-4)
    .map((message) => message.textContent!.trim());
  return recentInbound.join("\n");
}

/**
 * Keyword relevance score shared by selectRelevantKnowledge and the hybrid
 * search layer (Milestone 3). Query and item text pass through the same
 * Arabic/Franco normalization (tokenize / normalizeForSearch), so a Franco
 * query ("as3ar el7ala2a") matches Arabic knowledge ("أسعار الحلاقة").
 */
export function keywordRelevanceScore(
  item: Pick<
    KnowledgeItem,
    "title" | "content" | "topicTitle" | "topicKey" | "aliases"
  >,
  queryText: string,
): number {
  const tokens = new Set(meaningfulTokens(queryText));
  if (tokens.size === 0) return 0;

  const titleScore = overlapCount(tokens, item.title) * 5;
  const aliasScore = overlapCount(tokens, (item.aliases ?? []).join(" ")) * 5;
  const topicScore =
    overlapCount(tokens, `${item.topicTitle ?? ""} ${item.topicKey ?? ""}`) * 4;
  const contentScore = overlapCount(tokens, item.content);

  const normalizedQuery = normalizeForSearch(queryText);
  const normalizedTitle = normalizeForSearch(item.title);
  const normalizedTopic = normalizeForSearch(item.topicTitle ?? "");
  const phraseBonus =
    normalizedQuery.length >= 4
    && (
      normalizedTitle.includes(normalizedQuery)
      || normalizedTopic.includes(normalizedQuery)
      || normalizedQuery.includes(normalizedTitle)
    )
      ? 6
      : 0;

  return titleScore + aliasScore + topicScore + contentScore + phraseBonus;
}

/**
 * Near-duplicate sibling exclusion (adversarial cases 109–111): when
 * two candidate titles are near-duplicates (فرع حي النور/فرع حي
 * السلام, رابط تقييم … النور/السلام) and the query names a token
 * unique to one side, the other side is dropped from the selection,
 * so the model cannot pick the wrong branch/link from context.
 * Deliberately narrow: only title pairs with Jaccard ≥ 0.4 and
 * symmetric difference ≤ 3 count as siblings — a first version keyed
 * on any df=2 title token also excluded the protective pricing
 * policy on discount traps (golden traps 8/8→5/8) and was rejected
 * by measurement. A query naming both sides excludes neither.
 */
export function filterConflictingTitleSiblings<T extends { title: string }>(
  ordered: T[],
  candidates: Array<{ title: string }>,
  queryText: string,
): T[] {
  const queryTokens = new Set(tokenize(queryText));
  if (queryTokens.size === 0 || candidates.length < 2) return ordered;
  const titleTokens = candidates.map((c) => new Set(tokenize(c.title)));
  const excludedTitles = new Set<string>();
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = 0; j < candidates.length; j += 1) {
      if (i === j) continue;
      const a = titleTokens[i]!;
      const b = titleTokens[j]!;
      const shared = [...a].filter((t) => b.has(t)).length;
      const union = new Set([...a, ...b]).size;
      const symDiff = union - shared;
      if (union === 0 || shared / union < 0.4 || symDiff > 3) continue;
      const uniqueToA = [...a].filter((t) => !b.has(t));
      const uniqueToB = [...b].filter((t) => !a.has(t));
      // Query names A's side only → B is the wrong sibling.
      if (
        uniqueToA.some((t) => queryTokens.has(t))
        && !uniqueToB.some((t) => queryTokens.has(t))
      ) {
        excludedTitles.add(candidates[j]!.title);
      }
    }
  }
  if (excludedTitles.size === 0) return ordered;
  return ordered.filter((item) => !excludedTitles.has(item.title));
}

function fallbackRank(category: string): number {
  const index = FALLBACK_CATEGORY_ORDER.indexOf(
    category as (typeof FALLBACK_CATEGORY_ORDER)[number],
  );
  return index < 0 ? 99 : index;
}

export function selectRelevantKnowledge(params: {
  items: KnowledgeItem[];
  recentMessages: Array<
    Pick<Message, "direction" | "textContent" | "createdAtUtc">
  >;
  maxChars?: number;
  /** Injectable clock for validity filtering (tests). Defaults to now. */
  now?: Date;
  /**
   * Tenant filter, enforced here rather than trusted from the caller
   * (same rule as hybrid search): when given, other tenants' items
   * never reach ranking, topic expansion, or the fallback dump.
   */
  businessId?: string;
}): KnowledgeItem[] {
  const { recentMessages } = params;
  const maxChars = params.maxChars ?? DEFAULT_MAX_CHARS;
  // Milestone 2 hard rule: expired / not-yet-valid / superseded /
  // archived / inactive items never reach ranking, topic expansion, or
  // the fallback — an expired offer cannot appear in any reply.
  const items = filterCurrentlyValidKnowledge(
    params.businessId
      ? params.items.filter((item) => item.businessId === params.businessId)
      : params.items,
    params.now ?? new Date(),
  );
  if (items.length === 0) return [];

  const queryText = latestCustomerQuery(recentMessages);
  const ranked = items
    .map((item) => ({ item, score: keywordRelevanceScore(item, queryText) }))
    .sort((a, b) => b.score - a.score || b.item.updatedAtUtc.getTime() - a.item.updatedAtUtc.getTime());

  const seeds = ranked.filter((entry) => entry.score > 0).slice(0, MAX_SEEDS);
  const seedIds = new Set(seeds.map((entry) => entry.item.knowledgeItemId));
  const topicKeys = new Set(
    seeds
      .map((entry) => entry.item.topicKey?.trim())
      .filter((value): value is string => Boolean(value)),
  );

  let ordered: KnowledgeItem[];
  if (seeds.length > 0) {
    const expanded = ranked.filter(
      (entry) =>
        seedIds.has(entry.item.knowledgeItemId)
        || Boolean(entry.item.topicKey && topicKeys.has(entry.item.topicKey)),
    );

    ordered = filterConflictingTitleSiblings(
      expanded.map((entry) => entry.item),
      items,
      queryText,
    );
  } else {
    ordered = [...items].sort(
      (a, b) =>
        fallbackRank(a.category) - fallbackRank(b.category)
        || b.updatedAtUtc.getTime() - a.updatedAtUtc.getTime(),
    );
  }

  const selected: KnowledgeItem[] = [];
  let used = 0;
  for (const item of ordered) {
    const cost =
      item.title.length
      + item.content.length
      + (item.topicTitle?.length ?? 0)
      + 16;

    if (used + cost > maxChars) {
      continue;
    }
    selected.push(item);
    used += cost;
  }

  // If one relevant item alone exceeds the budget, do not return an empty context.
  if (selected.length === 0 && ordered[0]) {
    return [ordered[0]];
  }

  return selected;
}
