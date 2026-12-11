import { z } from "zod";

export const FILE_PREVIEW_LIMITS = { textBytes: 256 * 1024, imageBytes: 4 * 1024 * 1024, entries: 500 } as const;
export const MAX_STAT_PATHS = 200;
export const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdx", "mdown", "mkd"]);
export const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp",
};

export const FilePreviewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), path: z.string(), size: z.number(), modifiedAt: z.string(), text: z.string(), truncated: z.boolean() }),
  z.object({ kind: z.literal("image"), path: z.string(), size: z.number(), modifiedAt: z.string(), mimeType: z.string(), base64: z.string() }),
  z.object({ kind: z.literal("directory"), path: z.string(), modifiedAt: z.string(), entries: z.array(z.object({ name: z.string(), directory: z.boolean() })), total: z.number() }),
  z.object({ kind: z.literal("binary"), path: z.string(), size: z.number(), modifiedAt: z.string(), reason: z.enum(["binary", "too_large"]) }),
  z.object({ kind: z.literal("error"), path: z.string(), message: z.string() }),
]);
export type FilePreview = z.infer<typeof FilePreviewSchema>;

export const FileKindSchema = z.enum(["file", "directory", "missing", "unknown"]);
export type FileKind = z.infer<typeof FileKindSchema>;

const ICON_GROUPS: readonly [string, string][] = [
  ["FileText", "md markdown mdx txt rst log pdf doc docx rtf"],
  ["FileImage", "png jpg jpeg gif webp bmp svg ico tif tiff heic"],
  ["FileJson", "json jsonl ndjson json5"],
  ["FileCog", "yaml yml toml ini conf cfg env properties plist lock"],
  ["FileSpreadsheet", "csv tsv xls xlsx parquet"],
  ["FileArchive", "zip tar gz tgz bz2 xz 7z rar zst"],
  ["FileTerminal", "sh bash zsh fish ps1 bat cmd"],
  ["FileCode", "ts tsx mts cts js jsx mjs cjs py go rs java kt kts swift c h cc cpp hpp cs rb php lua dart scala sql html htm css scss less vue svelte xml diff patch proto graphql gradle r m zig nix tf"],
];
const ICON_BY_EXT: Record<string, string> = Object.fromEntries(ICON_GROUPS.flatMap(([icon, exts]) => exts.split(" ").map((e) => [e, icon])));

export const fileIconName = (ext: string, kind: FileKind | "guess-directory"): string =>
  kind === "directory" || kind === "guess-directory" ? "Folder" : kind === "missing" ? "FileX" : ICON_BY_EXT[ext] ?? "File";

const LANG_ALIASES: Record<string, string> = {
  mjs: "javascript", cjs: "javascript", js: "javascript", jsx: "jsx", ts: "typescript", mts: "typescript", cts: "typescript",
  tsx: "tsx", py: "python", rb: "ruby", rs: "rust", kt: "kotlin", sh: "bash", bash: "bash", zsh: "bash", yml: "yaml",
  h: "c", hpp: "cpp", cc: "cpp", cs: "csharp", patch: "diff", txt: "", log: "",
};
const FILENAME_LANGS: Record<string, string> = { dockerfile: "dockerfile", makefile: "makefile" };

export function codeLanguage(name: string, ext: string): string {
  const byName = FILENAME_LANGS[name.toLowerCase()];
  return byName !== undefined ? byName : !ext ? "" : LANG_ALIASES[ext] ?? (/^[a-z0-9+#-]{1,16}$/.test(ext) ? ext : "");
}

export function fenceCode(text: string, language: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}

export function excerptLines(text: string, lineStart: number, lineEnd = lineStart) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lineStart < 1 || lineStart > lines.length) return null;
  const from = Math.max(1, lineStart - 10), to = Math.min(lines.length, Math.max(lineEnd, lineStart) + 40);
  return from === 1 && to === lines.length ? null : { text: lines.slice(from - 1, to).join("\n"), from, to, total: lines.length };
}

export const formatBytes = (size: number): string =>
  size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
