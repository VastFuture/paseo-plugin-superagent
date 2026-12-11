import { execFile } from "node:child_process";
import path from "node:path";
import { t } from "./i18n";

export type ArchiveFormat = "zip" | "7z" | "rar";
export interface ArchiveEntry { name: string; size: number; directory: boolean; encrypted: boolean; symlink: boolean }
export interface ArchiveListing { format: ArchiveFormat; entries: ArchiveEntry[]; truncated: boolean }

const MAX_ENTRIES = 20_000, LISTED_FILES = 30, LISTED_WARNINGS = 5, NAME_MAX_CHARS = 120;
const BOMB_ABS = 2 * 1024 ** 3, BOMB_MIN = 200 * 1024 ** 2, BOMB_RATIO = 100;
const EXTENSIONS: Record<string, ArchiveFormat> = { ".zip": "zip", ".7z": "7z", ".rar": "rar" };
const FORMAT_LABEL: Record<ArchiveFormat, string> = { zip: "zip", "7z": "7z", rar: "RAR" };
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

export const archiveFormat = (fileName: string): ArchiveFormat | null => EXTENSIONS[path.extname(fileName).toLowerCase()] ?? null;

let utf8Strict: TextDecoder | null = null;
let gb18030: TextDecoder | null | undefined;
function decodeZipName(raw: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) return raw.toString("utf8");
  utf8Strict ??= new TextDecoder("utf-8", { fatal: true });
  try { return utf8Strict.decode(raw); } catch {}
  if (gb18030 === undefined) { try { gb18030 = new TextDecoder("gb18030"); } catch { gb18030 = null; } }
  return gb18030 ? gb18030.decode(raw) : raw.toString("latin1");
}

export function listZip(data: Buffer): ArchiveListing {
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(t("server.archive.notZip"));
  let count = data.readUInt16LE(eocd + 10), offset = data.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && data.readUInt32LE(loc) === 0x07064b50) {
      const z64 = Number(data.readBigUInt64LE(loc + 8));
      if (z64 + 56 <= data.length && data.readUInt32LE(z64) === 0x06064b50) {
        count = Number(data.readBigUInt64LE(z64 + 32));
        offset = Number(data.readBigUInt64LE(z64 + 48));
      }
    }
  }
  const entries: ArchiveEntry[] = [];
  for (let i = 0, pos = offset; i < count; i++) {
    if (entries.length >= MAX_ENTRIES) return { format: "zip", entries, truncated: true };
    if (pos + 46 > data.length || data.readUInt32LE(pos) !== 0x02014b50) throw new Error(t("server.archive.corrupt"));
    const madeBy = data.readUInt16LE(pos + 4), flags = data.readUInt16LE(pos + 8);
    let size = data.readUInt32LE(pos + 24);
    const nameLen = data.readUInt16LE(pos + 28), extraLen = data.readUInt16LE(pos + 30), commentLen = data.readUInt16LE(pos + 32);
    const extAttr = data.readUInt32LE(pos + 38);
    const nameStart = pos + 46, extraStart = nameStart + nameLen, next = extraStart + extraLen + commentLen;
    if (next > data.length) throw new Error(t("server.archive.corrupt"));
    let unicodeName: string | null = null;
    const extra = data.subarray(extraStart, extraStart + extraLen);
    for (let p = 0; p + 4 <= extra.length;) {
      const id = extra.readUInt16LE(p), body = extra.subarray(p + 4, p + 4 + extra.readUInt16LE(p + 2));
      if (id === 0x0001 && size === 0xffffffff && body.length >= 8) size = Number(body.readBigUInt64LE(0));
      if (id === 0x7075 && body.length > 5 && body[0] === 1) unicodeName = body.subarray(5).toString("utf8");
      p += 4 + body.length;
    }
    const name = unicodeName ?? decodeZipName(data.subarray(nameStart, extraStart), (flags & 0x800) !== 0);
    const unixMode = madeBy >> 8 === 3 ? extAttr >>> 16 : 0;
    entries.push({ name, size, directory: name.endsWith("/") || name.endsWith("\\"), encrypted: (flags & 1) !== 0, symlink: (unixMode & 0o170000) === 0o120000 });
    pos = next;
  }
  return { format: "zip", entries, truncated: false };
}

export function parseSevenZipSlt(output: string, format: ArchiveFormat): ArchiveListing {
  const entries: ArchiveEntry[] = [];
  for (const block of output.split(/\r?\n\s*\r?\n/)) {
    const fields = new Map<string, string>();
    for (const line of block.split(/\r?\n/)) {
      const m = /^([A-Za-z ]+?) = (.*)$/.exec(line);
      if (m) fields.set(m[1], m[2]);
    }
    const name = fields.get("Path");
    if (!name) continue;
    if (entries.length >= MAX_ENTRIES) return { format, entries, truncated: true };
    const attrs = fields.get("Attributes") ?? "";
    entries.push({
      name, size: Number.parseInt(fields.get("Size") ?? "0", 10) || 0,
      directory: fields.get("Folder") === "+" || /^D/.test(attrs),
      encrypted: fields.get("Encrypted") === "+", symlink: /\bl[rwx-]{9}\b/.test(attrs),
    });
  }
  return { format, entries, truncated: false };
}

export function listArchive(file: string, data: Buffer, format: ArchiveFormat): Promise<ArchiveListing> {
  if (format === "zip") return Promise.resolve(listZip(data));
  return new Promise((resolve, reject) => {
    execFile("7z", ["l", "-slt", "-ba", "-pnot-the-password", "--", file],
      { timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: "C.UTF-8" } },
      (error, stdout, stderr) => {
        if (/Wrong password|encrypted archive/i.test(`${stdout}\n${stderr}`)) return reject(new Error(t("server.archive.headersEncrypted")));
        if (error) {
          return reject(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? t("server.archive.no7z")
            : error.killed ? t("server.archive.listTimeout") : t("server.archive.unreadable")));
        }
        resolve(parseSevenZipSlt(stdout, format));
      });
  });
}

export function escapesRoot(name: string): boolean {
  const n = name.replace(/\\/g, "/");
  return n.startsWith("/") || /^[A-Za-z]:/.test(n) || n.split("/").includes("..");
}

const displayName = (name: string) => {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, "?");
  return clean.length > NAME_MAX_CHARS ? `${clean.slice(0, NAME_MAX_CHARS - 1)}…` : clean;
};
const sample = (names: string[]) => {
  const shown = names.slice(0, LISTED_WARNINGS).map(displayName).join(t("server.archive.separator"));
  return names.length > LISTED_WARNINGS ? t("server.archive.sampleMore", { shown, count: names.length }) : shown;
};

export const formatSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB`
    : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;

export function describeArchive(listing: ArchiveListing, archiveBytes: number): string[] {
  const junk = listing.entries.filter((e) => JUNK.test(e.name.replace(/\\/g, "/")));
  const real = listing.entries.filter((e) => !junk.includes(e));
  const files = real.filter((e) => !e.directory);
  const label = FORMAT_LABEL[listing.format];
  if (!files.length) return [t(listing.entries.length ? "server.archive.emptyMetadataOnly" : "server.archive.empty", { label })];
  const total = files.reduce((sum, e) => sum + e.size, 0);
  const size = formatSize(total);
  const lines = [
    t(listing.truncated ? "server.archive.headerTruncated" : "server.archive.header", { label, count: files.length, size }),
    ...files.slice(0, LISTED_FILES).map((e) => t("server.archive.entry", { name: displayName(e.name), size: formatSize(e.size) })),
    ...(files.length > LISTED_FILES ? [t("server.archive.moreFiles", { count: files.length - LISTED_FILES })] : []),
  ];
  const nested = files.filter((e) => archiveFormat(e.name) !== null);
  if (nested.length) lines.push(t("server.archive.nested", { count: nested.length, names: sample(nested.map((e) => e.name)) }));
  const encrypted = files.filter((e) => e.encrypted);
  if (encrypted.length) lines.push(encrypted.length === files.length ? t("server.archive.encryptedAll") : t("server.archive.encryptedSome", { count: encrypted.length }));
  const escaping = real.filter((e) => escapesRoot(e.name)).map((e) => e.name);
  if (escaping.length) lines.push(t("server.archive.escaping", { names: sample(escaping) }));
  const links = real.filter((e) => e.symlink).map((e) => e.name);
  if (links.length) lines.push(t("server.archive.symlinks", { names: sample(links) }));
  const ratio = archiveBytes > 0 ? total / archiveBytes : 0;
  if (total > BOMB_ABS || (total > BOMB_MIN && ratio > BOMB_RATIO)) lines.push(t("server.archive.bomb", { size, ratio: Math.round(ratio) }));
  if (junk.length) lines.push(t("server.archive.junk", { count: junk.length }));
  return lines;
}

export async function inspectArchive(file: string, data: Buffer, fileName: string): Promise<string[]> {
  const format = archiveFormat(fileName);
  if (!format) return [];
  try { return describeArchive(await listArchive(file, data, format), data.length); }
  catch (error) { return [t("server.archive.unlisted", { label: FORMAT_LABEL[format], error: error instanceof Error ? error.message : String(error) })]; }
}
