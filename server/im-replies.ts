import { markdownPreview } from "../shared/labels";
import { truncate } from "../shared/model";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function splitImReply(text: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 16) throw new Error("IM message limit must be at least 16");
  if (!text) return [];
  if (text.length <= maxChars) return [text];
  for (let digits = 1; ; digits++) {
    const bodies = splitBodies(text, maxChars - (2 * digits + 4));
    if (String(bodies.length).length <= digits) return bodies.map((b, i) => `[${i + 1}/${bodies.length}] ${b}`);
  }
}

function splitBodies(text: string, limit: number): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length;) {
    let end = offset;
    for (const { segment } of segmenter.segment(text.slice(offset))) {
      if (end + segment.length > offset + limit) break;
      end += segment.length;
    }
    if (end === offset) {
      end = Math.min(offset + limit, text.length);
      if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--;
    }
    if (end < text.length) {
      const win = text.slice(offset, end), para = win.lastIndexOf("\n\n"), nl = win.lastIndexOf("\n");
      if (para >= 0) end = offset + para + 2;
      else if (nl >= 0) end = offset + nl + 1;
      if (text[end - 1] === "\r" && text[end] === "\n") end--;
    }
    chunks.push(text.slice(offset, end));
    offset = end;
  }
  return chunks;
}

export const deliveryPreview = (parts: string[], max = 120): string =>
  truncate(markdownPreview((parts[0] ?? "").replace(/^\[\d+\/\d+\] /, "")).replace(/\s+/g, " ").trim(), max);
