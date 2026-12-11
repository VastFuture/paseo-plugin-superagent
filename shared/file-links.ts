export interface FileLink {
  path: string;
  label: string;
  lineStart?: number;
  lineEnd?: number;
  directory: boolean;
}

export const MAX_FILE_LINKS = 12;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LINK = /!?\[((?:[^\[\]\\]|\\.)*)\]\(\s*(<[^<>\n]*>|(?:[^\s()\\]|\\.|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const blank = (s: string) => s.replace(/[^\n]/g, " ");

export function extractFileLinks(markdown: string, limit = MAX_FILE_LINKS): FileLink[] {
  const masked = maskCode(markdown);
  const seen = new Set<string>();
  const links: FileLink[] = [];
  for (const m of masked.matchAll(LINK)) {
    if (m[0].startsWith("!")) continue;
    const text = markdown.slice((m.index ?? 0) + 1, (m.index ?? 0) + 1 + m[1].length);
    const target = parseFileTarget(m[2]);
    if (!target) continue;
    const key = `${target.path}#${target.lineStart ?? ""}-${target.lineEnd ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = text.replace(/\\(.)/g, "$1").replace(/`+/g, "").replace(/\s+/g, " ").trim() || basename(target.path);
    links.push({ ...target, label });
    if (links.length >= limit) break;
  }
  return links;
}

export function parseFileTarget(raw: string): Omit<FileLink, "label"> | null {
  let target = raw.trim().replace(/^<([\s\S]*)>$/, "$1").trim().replace(/\\([!-/:-@[-`{-~])/g, "$1");
  if (/^file:/i.test(target)) {
    target = target.replace(/^file:(\/\/(localhost)?)?/i, "");
    if (/^\/[A-Za-z]:\//.test(target)) target = target.slice(1);
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) {
    return null;
  }
  try { target = decodeURI(target); } catch {}
  let lineStart: number | undefined, lineEnd: number | undefined;
  const line = /#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(target) ?? /:(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/.exec(target);
  if (line) {
    target = target.slice(0, line.index);
    lineStart = Number(line[1]);
    lineEnd = line[2] ? Number(line[2]) : undefined;
  } else {
    target = target.replace(/[?#].*$/, "");
  }
  if (!target.startsWith("/") && !target.startsWith("~/") && !/^[A-Za-z]:[\\/]/.test(target)) return null;
  const directory = /[\\/]$/.test(target) && target.length > 1;
  const path = directory ? target.replace(/[\\/]+$/, "") : target;
  if (!path || path === "~") return null;
  return {
    path, directory,
    ...(lineStart && lineStart > 0 ? { lineStart } : {}),
    ...(lineStart && lineEnd && lineEnd >= lineStart ? { lineEnd } : {}),
  };
}

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const i = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return i >= 0 ? trimmed.slice(i + 1) || trimmed : trimmed;
}

export function extensionOf(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export const lineSuffix = (link: Pick<FileLink, "lineStart" | "lineEnd">): string =>
  !link.lineStart ? "" : link.lineEnd && link.lineEnd !== link.lineStart ? `:${link.lineStart}-${link.lineEnd}` : `:${link.lineStart}`;

function maskCode(markdown: string): string {
  let fence: string | null = null;
  const text = markdown.split("\n").map((line) => {
    const open = FENCE.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !line.slice(open[0].length).trim()) fence = null;
      return blank(line);
    }
    if (open) { fence = open[1]; return blank(line); }
    return line;
  }).join("\n");
  let out = "", i = 0;
  while (i < text.length) {
    const tick = text.indexOf("`", i);
    if (tick < 0) break;
    let run = tick;
    while (text[run] === "`") run++;
    const len = run - tick;
    let close = -1;
    for (let j = run; j < text.length;) {
      const next = text.indexOf("`", j);
      if (next < 0) break;
      let end = next;
      while (text[end] === "`") end++;
      if (end - next === len) { close = next; break; }
      j = end;
    }
    if (close < 0) { out += text.slice(i, run); i = run; continue; }
    out += text.slice(i, run) + blank(text.slice(run, close)) + text.slice(tick, run);
    i = close + len;
  }
  return out + text.slice(i);
}
