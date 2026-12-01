import { readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";

import type { InputFile } from "@teststaff/ci-failure-triage-core";
import { LIMITS } from "@teststaff/ci-failure-triage-core/limits";

/**
 * Turns the command's paths into report files: files as named, directories searched recursively for .json, .xml and
 * .zip (node_modules, .git and dot folders skipped), and patterns with `*`, `**` and `?` (Windows shells do not expand them, so the
 * tool does). A small walker rather than `fs.promises.glob`, which is stable only from Node 22.17 and 24.0.
 */

export interface Found {
  /** Absolute path. */
  path: string;
  /** How the user named it: a file one by one, or through a directory or a pattern. */
  via: "file" | "directory" | "pattern";
}

export interface Resolved {
  files: Found[];
  /** Paths that named nothing (the tool's own words; a path is the user's own input). */
  missing: string[];
  /** A directory or pattern that found more than MAX_FOUND_FILES reports; the rest were not read. */
  truncated: string[];
}

const REPORT_EXT = /\.(json|xml|zip)$/i;
const SKIP_DIRS = new Set(["node_modules", ".git"]);
/** Files read from directories and patterns at most (the engine keeps 20 runs; a CI job writes far fewer files). */
export const MAX_FOUND_FILES = 10_000;

export function hasMagic(p: string): boolean {
  return /[*?]/.test(p);
}

/**
 * A pattern's segments (after the static base) as one regular expression over `/`-separated relative paths. As in
 * shells, `*`, `?` and `**` do not match a name that starts with a dot unless the pattern's segment does.
 */
export function patternRegExp(segments: string[], caseInsensitive: boolean): RegExp {
  let src = "";
  segments.forEach((seg, i) => {
    const last = i === segments.length - 1;
    if (seg === "**") {
      src += last ? "(?:(?!\\.)[^/]+/)*(?!\\.)[^/]+" : "(?:(?!\\.)[^/]+/)*";
      return;
    }
    const body = seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
    src += seg.startsWith(".") ? body : `(?!\\.)${body}`;
    if (!last) src += "/";
  });
  return new RegExp(`^${src}$`, caseInsensitive ? "i" : "");
}

interface Walk {
  /** Which files count (only these are kept and counted against the cap). */
  accept: (rel: string) => boolean;
  /** Directories deeper than this are not entered (a pattern without `**`). */
  maxDepth: number;
  /** Skip node_modules and .git. */
  skipVendored: boolean;
  /** Enter directories whose name starts with a dot. */
  dotDirs: boolean;
  /** Absolute paths never read (the history and output files). */
  exclude: Set<string>;
  out: { abs: string; rel: string }[];
  truncated: boolean;
}

const pathKey = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

async function walk(dir: string, rel: string, depth: number, w: Walk): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // unreadable directory: skipped
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (w.truncated) return;
    const abs = join(dir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    // Symbolic links to directories are not followed (no loops); links to files are read.
    if (e.isDirectory()) {
      if (w.skipVendored && SKIP_DIRS.has(e.name)) continue;
      if (!w.dotDirs && e.name.startsWith(".")) continue;
      if (depth < w.maxDepth) await walk(abs, r, depth + 1, w);
    } else if (w.accept(r) && !w.exclude.has(pathKey(abs))) {
      if (!(e.isFile() || (e.isSymbolicLink() && (await stat(abs).catch(() => null))?.isFile()))) continue;
      if (w.out.length >= MAX_FOUND_FILES) {
        w.truncated = true;
        return;
      }
      w.out.push({ abs, rel: r });
    }
  }
}

export async function resolveInputs(paths: string[], cwd: string, excludePaths: string[] = []): Promise<Resolved> {
  const files: Found[] = [];
  const missing: string[] = [];
  const truncated: string[] = [];
  const seen = new Set<string>();
  const exclude = new Set(excludePaths.map(pathKey));
  const add = (path: string, via: Found["via"]) => {
    const key = pathKey(path);
    if (seen.has(key)) return;
    seen.add(key);
    files.push({ path, via });
  };

  for (const raw of paths) {
    const p = raw.replace(/\\/g, "/");
    if (hasMagic(p)) {
      const segments = p.split("/");
      const firstMagic = segments.findIndex(hasMagic);
      const baseSegs = segments.slice(0, firstMagic);
      let base = baseSegs.length ? baseSegs.join("/") || "/" : ".";
      if (/^[A-Za-z]:$/.test(base)) base += "/"; // "C:" alone is the drive's current folder, not its root
      const baseAbs = isAbsolute(base) ? resolve(base) : resolve(cwd, base);
      const rest = segments.slice(firstMagic);
      const re = patternRegExp(rest, process.platform === "win32");
      const w: Walk = {
        accept: (rel) => re.test(rel),
        maxDepth: rest.includes("**") ? Infinity : rest.length - 1,
        // node_modules, .git and dot folders are skipped unless the pattern names them.
        skipVendored: !rest.some((s) => SKIP_DIRS.has(s)),
        dotDirs: rest.some((s) => s.startsWith(".")),
        exclude,
        out: [],
        truncated: false,
      };
      await walk(baseAbs, "", 0, w);
      if (!w.out.length) missing.push(raw);
      if (w.truncated) truncated.push(raw);
      for (const f of w.out) add(f.abs, "pattern");
      continue;
    }
    const abs = resolve(cwd, raw);
    const s = await stat(abs).catch(() => null);
    if (!s) {
      missing.push(raw);
    } else if (s.isDirectory()) {
      const w: Walk = {
        accept: (rel) => REPORT_EXT.test(rel) && !rel.split("/").pop()!.startsWith("."),
        maxDepth: Infinity,
        skipVendored: true,
        dotDirs: false,
        exclude,
        out: [],
        truncated: false,
      };
      await walk(abs, "", 0, w);
      if (!w.out.length) missing.push(raw);
      if (w.truncated) truncated.push(raw);
      for (const f of w.out) add(f.abs, "directory");
    } else {
      add(abs, "file");
    }
  }
  return { files, missing, truncated };
}

export interface ReadResult {
  inputs: InputFile[];
  /** Files not read: too large to be a report (the engine would refuse them) or unreadable. */
  skipped: { path: string; reason: "too-large" | "total-too-large" | "unreadable" }[];
}

/**
 * Reads the files with their base name and modification time, as the page passes `File` objects, so the exports
 * equal the page's for the same files. A file over the engine's total limit is not read into memory at all (the
 * engine checks each file and zip entry against its own limits).
 */
export async function readInputs(found: Found[]): Promise<ReadResult> {
  const inputs: InputFile[] = [];
  const skipped: ReadResult["skipped"] = [];
  let total = 0;
  // Zips found in folders (often traces or screenshots) come after the reports, so they cannot use up the size
  // budget first.
  const isZip = (f: Found) => f.via !== "file" && /\.zip$/i.test(f.path);
  const ordered = [...found.filter((f) => !isZip(f)), ...found.filter(isZip)];
  for (const f of ordered) {
    const s = await stat(f.path).catch(() => null);
    if (!s) {
      skipped.push({ path: f.path, reason: "unreadable" });
      continue;
    }
    if (s.size > LIMITS.maxTotalBytes) {
      skipped.push({ path: f.path, reason: "too-large" });
      continue;
    }
    if (total + s.size > LIMITS.maxTotalBytes) {
      skipped.push({ path: f.path, reason: "total-too-large" });
      continue;
    }
    total += s.size;
    try {
      const data = new Uint8Array(await readFile(f.path));
      inputs.push({ name: basename(f.path), lastModified: Math.trunc(s.mtimeMs), data });
    } catch {
      skipped.push({ path: f.path, reason: "unreadable" });
    }
  }
  return { inputs, skipped };
}
