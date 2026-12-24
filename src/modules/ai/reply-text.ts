/**
 * WhatsApp-safe plain-text normalization for outbound AI replies.
 *
 * Customers must never see leaked Markdown (code fences, **bold**, headings,
 * link syntax, tables). This strips formatting markers only: Arabic text,
 * numbers/prices, phone numbers and bare URLs are preserved verbatim.
 * Applied in the AI send path (orchestrator) to every reply — freshly
 * generated, reused after a crash, or ERP-verified — so the stored message
 * always matches what was sent.
 */

const URL_PATTERN = /https?:\/\/[^\s<>()[\]{}"']+|www\.[^\s<>()[\]{}"']+/gi;

export function stripMarkdownForWhatsApp(raw: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n");

  // Protect bare URLs first: underscores/asterisks inside a URL are data,
  // not emphasis, and must survive untouched.
  const urls: string[] = [];
  text = text.replace(URL_PATTERN, (url) => {
    // A trailing sentence punctuation mark is not part of the URL.
    const trailing = /[.,;:!?؟،؛]+$/.exec(url)?.[0] ?? "";
    const core = trailing ? url.slice(0, -trailing.length) : url;
    urls.push(core);
    return `\u0000${urls.length - 1}\u0000${trailing}`;
  });

  // Fenced code blocks (```lang ... ``` and ~~~): keep the inner text only.
  text = text.replace(
    /^[ \t]*(?:```+|~~~+)[^\n]*\n?([\s\S]*?)^[ \t]*(?:```+|~~~+)[ \t]*$/gm,
    "$1",
  );
  // Unclosed fence at start/end (the leaked-``` case from production).
  text = text.replace(/^[ \t]*(?:```+|~~~+)[a-zA-Z0-9_-]*[ \t]*\n?/gm, "");
  text = text.replace(/\n?[ \t]*(?:```+|~~~+)[ \t]*$/g, "");

  // Images and links: keep the label and the target (URLs already protected
  // when bare; a protected placeholder may sit inside the parentheses).
  text = text.replace(
    /!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_match, label: string, target: string) => {
      const cleanLabel = label.trim();
      if (!cleanLabel || cleanLabel === target) return target;
      return `${cleanLabel} ${target}`;
    },
  );
  // Reference-style links [label][ref] and shortcut links [label].
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
  // Autolinks <https://…> were URL-protected above; unwrap leftover <…>.
  text = text.replace(/<(\u0000\d+\u0000)>/g, "$1");
  // HTML tags: drop the tag, keep the text. Never touch "a < b" math.
  text = text.replace(/<\/?[a-zA-Z][^>\n]*>/g, "");

  const lines = text.split("\n").flatMap((line) => {
    let out = line;
    // Table separator row |---|:---:| is pure formatting.
    if (/^\s*\|?[\s:|-]+\|?\s*$/.test(out) && out.includes("-") && out.includes("|")) {
      return [];
    }
    // Table row: cells become a readable dash-separated line.
    if (/^\s*\|.*\|\s*$/.test(out)) {
      out = out
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(" - ");
    }
    // Headings and blockquotes.
    out = out.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/^\s{0,3}>\s?/, "");
    // Horizontal rules.
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(out)) return [];
    // Unordered list markers become a plain bullet; ordered numbers are
    // content (prices/steps) and stay.
    out = out.replace(/^(\s*)[-*+]\s+(?=\S)/, "$1• ");
    // Task-list checkboxes.
    out = out.replace(/^(\s*•\s*)\[[ xX]\]\s+/, "$1");
    return [out];
  });
  text = lines.join("\n");

  // Inline code.
  text = text.replace(/`([^`\n]+)`/g, "$1");
  text = text.replace(/``([^`\n]+)``/g, "$1");

  // Emphasis, repeated for nesting (***x***, **_x_**). Underscore emphasis
  // requires word boundaries so snake_case and Arabic-adjacent underscores
  // are not eaten.
  for (let i = 0; i < 4; i += 1) {
    const before = text;
    text = text
      .replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
      .replace(/___([^_\n]+)___/g, "$1")
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/__([^_\n]+)__/g, "$1")
      .replace(/~~([^~\n]+)~~/g, "$1")
      .replace(/(^|[^\w*])\*([^*\n]+)\*(?=$|[^\w*])/g, "$1$2")
      .replace(/(^|[^\w_])_([^_\n]+)_(?=$|[^\w_])/g, "$1$2")
      .replace(/(^|[^\w~])~([^~\n]+)~(?=$|[^\w~])/g, "$1$2");
    if (text === before) break;
  }

  // Escaped markdown punctuation becomes the literal character.
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, "$1");
  // Any stray fence/backtick left over is formatting, never content.
  text = text.replace(/`+/g, "");

  // Restore protected URLs.
  text = text.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => urls[Number(index)] ?? "");

  return text
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
