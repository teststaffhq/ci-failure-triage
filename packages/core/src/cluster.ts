import { THRESHOLDS } from "./limits";
import type { Attempt, Category, Cluster, ClusterExample, FileGroup, MergeKind, Run, TestResult } from "./model";
import { CATEGORY_RULES, isGeneric } from "./normalize";
import { compareStrings, hash } from "./util";

/**
 * Clustering. The message template is the primary key, not the stack.
 * - Tier A (exact): errorType + template. A generic template (fewer than THRESHOLDS.genericMinTokens words) is also
 *   split by file and never merges in tier B.
 * - Tier B (union-find over tier-A groups): same category and same length with ≥ positionalSimilarity of positions
 *   equal, or token-set Jaccard ≥ jaccard; or the same helper frame and error type. Skipped above tierBMaxGroups.
 * Edges are decided between tier-A groups only, so the components (and every id) do not depend on input order.
 */

/**
 * The version of the cause fingerprints. It changes whenever the masks, the templates, the tier-A key or the hash
 * change, so a fingerprint saved by another version is never compared with today's (history files record it).
 */
export const FINGERPRINT_VERSION = 1;

/** The tier-A key of a failed attempt: error type + template, plus the test's file for a generic template. */
export function causeKey(errorType: string | null, template: string, generic: boolean, file: string): string {
  return generic ? `g\u0000${errorType ?? ""}\u0000${template}\u0000${file}` : `a\u0000${errorType ?? ""}\u0000${template}`;
}

/** A cause fingerprint: the tier-A key hashed (14 hex digits). */
export function causeFingerprint(key: string): string {
  return hash(key);
}

interface Item {
  test: TestResult;
  attempt: Attempt;
  runOrder: number;
}

interface GroupA {
  key: string;
  template: string;
  errorType: string | null;
  generic: boolean;
  items: Item[];
  category: Category;
  tokens: number[];
  set: number[];
  helpers: Set<string>;
}

class UnionFind {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    let r = i;
    while (this.parent[r] !== r) r = this.parent[r]!;
    while (this.parent[i] !== r) {
      const next = this.parent[i]!;
      this.parent[i] = r;
      i = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

const CATEGORY_ORDER: Category[] = [...CATEGORY_RULES.map((r) => r.category), "other"];

function majority<T>(values: T[], tieOrder: (a: T, b: T) => number): T {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: T = values[0]!;
  let bestN = -1;
  for (const [v, n] of counts) {
    if (n > bestN || (n === bestN && tieOrder(v, best) < 0)) {
      best = v;
      bestN = n;
    }
  }
  return best;
}

function positional(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let eq = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) eq++;
  return eq / a.length;
}

/** Jaccard of two sorted unique id arrays. */
function jaccard(a: number[], b: number[]): number {
  let i = 0;
  let j = 0;
  let inter = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      inter++;
      i++;
      j++;
    } else if (a[i]! < b[j]!) i++;
    else j++;
  }
  const union = a.length + b.length - inter;
  return union === 0 ? 0 : inter / union;
}

function pct(x: number): number {
  return Math.round(x * 100);
}

export interface ClusterOutput {
  clusters: Cluster[];
  byFile: FileGroup[];
  tierBSkipped: boolean;
}

export function clusterFailures(runs: Run[], tests: TestResult[]): ClusterOutput {
  const runOrder = new Map(runs.map((r) => [r.id, r.order]));
  const latest = runs.length ? runs[runs.length - 1]!.id : null;

  // Tier A.
  const groupsByKey = new Map<string, GroupA>();
  // A report repeats a few templates many times: each is tokenized once.
  const genericOf = new Map<string, boolean>();
  for (const test of tests) {
    for (const attempt of test.attempts) {
      let generic = genericOf.get(attempt.template);
      if (generic === undefined) {
        generic = isGeneric(attempt.template);
        genericOf.set(attempt.template, generic);
      }
      const key = causeKey(attempt.errorType, attempt.template, generic, test.file);
      let g = groupsByKey.get(key);
      if (!g) {
        g = { key, template: attempt.template, errorType: attempt.errorType, generic, items: [], category: "other", tokens: [], set: [], helpers: new Set() };
        groupsByKey.set(key, g);
      }
      g.items.push({ test, attempt, runOrder: runOrder.get(test.runId) ?? 0 });
      if (attempt.helperFrame) g.helpers.add(attempt.helperFrame);
    }
  }
  const groups = [...groupsByKey.values()].sort((a, b) => compareStrings(a.key, b.key));
  const catRank = (c: Category) => CATEGORY_ORDER.indexOf(c);
  for (const g of groups) g.category = majority(g.items.map((i) => i.attempt.category), (a, b) => catRank(a) - catRank(b));

  // Tier B.
  const uf = new UnionFind(groups.length);
  const edges: { a: number; b: number; kind: MergeKind; sim: number }[] = [];
  const tierBSkipped = groups.length > THRESHOLDS.tierBMaxGroups;
  if (!tierBSkipped) {
    const vocab = new Map<string, number>();
    const idOf = (t: string) => {
      let id = vocab.get(t);
      if (id === undefined) {
        id = vocab.size;
        vocab.set(t, id);
      }
      return id;
    };
    for (const g of groups) {
      g.tokens = g.template.split(" ").map(idOf);
      g.set = [...new Set(g.tokens)].sort((x, y) => x - y);
    }
    // As built: template merges also require the same error type (a TypeError and a RangeError with similar words
    // are different causes). Buckets are category + error type.
    const byCat = new Map<string, number[]>();
    groups.forEach((g, i) => {
      if (g.generic) return;
      const bucket = `${g.category}\u0000${g.errorType ?? ""}`;
      const list = byCat.get(bucket);
      if (list) list.push(i);
      else byCat.set(bucket, [i]);
    });
    for (const idxs of byCat.values()) {
      for (let x = 0; x < idxs.length; x++) {
        const ga = groups[idxs[x]!]!;
        for (let y = x + 1; y < idxs.length; y++) {
          const gb = groups[idxs[y]!]!;
          const p = positional(ga.tokens, gb.tokens);
          if (p >= THRESHOLDS.positionalSimilarity) {
            edges.push({ a: idxs[x]!, b: idxs[y]!, kind: "positional", sim: p });
            uf.union(idxs[x]!, idxs[y]!);
            continue;
          }
          const small = Math.min(ga.set.length, gb.set.length);
          const large = Math.max(ga.set.length, gb.set.length);
          if (large === 0 || small / large < THRESHOLDS.jaccard) continue;
          const j = jaccard(ga.set, gb.set);
          if (j >= THRESHOLDS.jaccard) {
            edges.push({ a: idxs[x]!, b: idxs[y]!, kind: "jaccard", sim: j });
            uf.union(idxs[x]!, idxs[y]!);
          }
        }
      }
    }
    const byHelper = new Map<string, number>();
    groups.forEach((g, i) => {
      if (g.generic) return;
      // As built: the helper merge also requires the same category, so one page-object method with several
      // different assertions (all "Error" in Playwright) does not pull timeouts and assertions together.
      for (const h of [...g.helpers].sort()) {
        const k = `${h}\u0000${g.errorType ?? ""}\u0000${g.category}`;
        const first = byHelper.get(k);
        if (first === undefined) byHelper.set(k, i);
        else {
          edges.push({ a: first, b: i, kind: "helper", sim: 1 });
          uf.union(first, i);
        }
      }
    });
  }

  // Components.
  const comps = new Map<number, number[]>();
  groups.forEach((_, i) => {
    const r = uf.find(i);
    const list = comps.get(r);
    if (list) list.push(i);
    else comps.set(r, [i]);
  });
  const edgesByRoot = new Map<number, typeof edges>();
  for (const e of edges) {
    const r = uf.find(e.a);
    const list = edgesByRoot.get(r);
    if (list) list.push(e);
    else edgesByRoot.set(r, [e]);
  }

  const totalAttempts = groups.reduce((n, g) => n + g.items.length, 0);
  const clusters: Cluster[] = [];
  for (const [root, idxs] of comps) {
    const members = idxs.map((i) => groups[i]!);
    const items = members.flatMap((g) => g.items);
    const id = "c" + hash(members.map((g) => g.key).sort().join("\n"));
    for (const it of items) it.attempt.clusterId = id;

    const templates = [...new Set(members.map((g) => g.template))].sort();
    // The member with the most failures: its original-case display is what people read (lowercased, a display equals
    // its template, word for word, so the positions line up).
    const main = [...members].sort((a, b) => b.items.length - a.items.length || compareStrings(a.key, b.key))[0]!;
    const mainDisplay = majority(
      main.items.map((i) => i.attempt.display),
      compareStrings,
    );
    let tpl: string;
    let display: string;
    const split = templates.map((t) => t.split(" "));
    if (split.every((s) => s.length === split[0]!.length)) {
      const same = split[0]!.map((tok, i) => split.every((s) => s[i] === tok));
      tpl = split[0]!.map((tok, i) => (same[i] ? tok : "<*>")).join(" ");
      const shown = mainDisplay.split(" ");
      display = shown.length === same.length ? shown.map((tok, i) => (same[i] ? tok : "<*>")).join(" ") : tpl;
    } else {
      tpl = main.template;
      display = mainDisplay;
    }

    const title = majority(
      items.map((i) => i.attempt.firstLine),
      compareStrings,
    );
    const errorType = majority(
      items.map((i) => i.attempt.errorType ?? ""),
      compareStrings,
    );
    const category = majority(
      items.map((i) => i.attempt.category),
      (a, b) => catRank(a) - catRank(b),
    );
    const rule = majority(
      items.filter((i) => i.attempt.category === category).map((i) => i.attempt.rule),
      compareStrings,
    );

    const generic = members.length === 1 && members[0]!.generic;
    const compEdges = edgesByRoot.get(root) ?? [];
    const kinds: MergeKind[] = generic ? ["generic"] : members.length === 1 ? ["exact"] : [...new Set(compEdges.map((e) => e.kind))].sort();
    const reasonParts: string[] = [];
    if (generic) {
      reasonParts.push(
        `Generic message (fewer than ${THRESHOLDS.genericMinTokens} words once variable parts are masked), so it is grouped by file: ${items[0]!.test.file || "(no file)"}.`,
      );
    } else {
      if (members.length === 1) reasonParts.push("Same message once numbers, ids, times, paths and other variable parts are masked.");
      const minSim = (k: MergeKind) => Math.min(...compEdges.filter((e) => e.kind === k).map((e) => e.sim));
      if (kinds.includes("positional"))
        reasonParts.push(`Messages of the same length match in at least ${pct(minSim("positional"))}% of word positions; positions that differ show as <*>.`);
      if (kinds.includes("jaccard")) reasonParts.push(`Messages share at least ${pct(minSim("jaccard"))}% of their words.`);
      if (kinds.includes("helper")) {
        const hs = [...new Set(compEdges.filter((e) => e.kind === "helper").flatMap((e) => [...groups[e.a]!.helpers].filter((h) => groups[e.b]!.helpers.has(h))))].sort();
        reasonParts.push(`Same helper frame (${hs.join(", ")}) and error type (${errorType || "none"}).`);
      }
    }

    const perRun = runs.map((r) => {
      const inRun = items.filter((i) => i.test.runId === r.id);
      return { runId: r.id, attempts: inRun.length, tests: new Set(inRun.map((i) => i.test.key)).size };
    });
    const seen = perRun.filter((c) => c.attempts > 0);
    const testKeys: string[] = [];
    const seenKeys = new Set<string>();
    const byName = [...items].sort((a, b) => compareStrings(a.test.name, b.test.name) || compareStrings(a.test.key, b.test.key));
    for (const it of byName) {
      if (!seenKeys.has(it.test.key)) {
        seenKeys.add(it.test.key);
        testKeys.push(it.test.key);
      }
    }

    // Examples: latest run first, one per test before repeating a test.
    const ordered = [...items].sort(
      (a, b) => b.runOrder - a.runOrder || compareStrings(a.test.name, b.test.name) || a.attempt.index - b.attempt.index,
    );
    const examples: ClusterExample[] = [];
    const exampleTests = new Set<string>();
    for (const pass of [0, 1]) {
      for (const it of ordered) {
        if (examples.length >= THRESHOLDS.maxExamples) break;
        if (pass === 0 && exampleTests.has(it.test.key)) continue;
        // Second pass: more examples of the same tests, only when they show a different message.
        if (pass === 1 && examples.some((e) => e.message === it.attempt.evidence)) continue;
        exampleTests.add(it.test.key);
        examples.push({
          runId: it.test.runId,
          testKey: it.test.key,
          testName: it.test.name,
          file: it.test.file,
          message: it.attempt.evidence,
          errorFile: it.attempt.file,
          line: it.attempt.line,
        });
      }
    }

    clusters.push({
      id,
      rank: 0,
      title,
      template: tpl,
      display,
      errorType: errorType || null,
      category,
      rule,
      reason: { kinds, text: reasonParts.join(" ") },
      generic,
      failedAttempts: items.length,
      tests: seenKeys.size,
      runs: seen.length,
      files: new Set(items.map((i) => i.test.file)).size,
      share: totalAttempts ? items.length / totalAttempts : 0,
      firstRunId: seen[0]?.runId ?? "",
      lastRunId: seen[seen.length - 1]?.runId ?? "",
      perRun,
      retryFlakeAttempts: items.filter((i) => i.test.status === "flaky").length,
      examples,
      testKeys,
      memberTemplates: templates,
      fingerprints: members.map((g) => causeFingerprint(g.key)).sort(),
      newInLatest: runs.length >= 2 && seen[0]?.runId === latest,
      notInLatest: runs.length >= 2 && seen[seen.length - 1]?.runId !== latest,
    });
  }

  clusters.sort((a, b) => b.tests - a.tests || b.runs - a.runs || b.failedAttempts - a.failedAttempts || compareStrings(a.id, b.id));
  clusters.forEach((c, i) => (c.rank = i + 1));

  // By file (the "by file" toggle).
  const rankOf = new Map(clusters.map((c) => [c.id, c.rank]));
  const files = new Map<string, { attempts: number; tests: Set<string>; clusters: Set<string> }>();
  for (const test of tests) {
    for (const a of test.attempts) {
      let f = files.get(test.file);
      if (!f) {
        f = { attempts: 0, tests: new Set(), clusters: new Set() };
        files.set(test.file, f);
      }
      f.attempts++;
      f.tests.add(test.key);
      if (a.clusterId) f.clusters.add(a.clusterId);
    }
  }
  const byFile: FileGroup[] = [...files.entries()]
    .map(([file, f]) => ({
      file,
      failedAttempts: f.attempts,
      tests: f.tests.size,
      clusterIds: [...f.clusters].sort((x, y) => rankOf.get(x)! - rankOf.get(y)!),
    }))
    .sort((a, b) => b.failedAttempts - a.failedAttempts || b.tests - a.tests || compareStrings(a.file, b.file));

  return { clusters, byFile, tierBSkipped };
}
