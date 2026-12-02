/**
 * The engine's code span and code block (packages/core/src/export.ts), copied so the CLI keeps the engine as an
 * import of its npm package (the engine does not export them, up to 1.3.0 at least). `summary.test.ts` checks that both give exactly
 * the engine's output on hostile inputs, so the summary is escaped as the comment is: GitHub ends a code span fence at
 * 80 backticks and a code block fence at 255, so runs of more than 40 backticks are split with a zero-width space.
 */

const MAX_TICKS = 40;
const LONG_TICKS = new RegExp(`\`{${MAX_TICKS + 1},}`, "g");
const TICK_CHUNKS = new RegExp(`\`{1,${MAX_TICKS}}`, "g");
const ZWSP = String.fromCharCode(0x200b);

function longestRun(text: string, ch: string): number {
  let best = 0;
  let cur = 0;
  for (const c of text) {
    cur = c === ch ? cur + 1 : 0;
    if (cur > best) best = cur;
  }
  return best;
}

function shortTicks(text: string): string {
  return text.replace(LONG_TICKS, (run) => run.match(TICK_CHUNKS)!.join(ZWSP));
}

/** An inline code span that holds any text, backticks included. */
export function codeSpan(text: string): string {
  const t = shortTicks(text.replace(/\n/g, " "));
  const fence = "`".repeat(longestRun(t, "`") + 1);
  const pad = t.startsWith("`") || t.endsWith("`") || t.startsWith(" ") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** A fenced block that holds any text. */
export function codeBlock(text: string, lang = "text"): string {
  const t = shortTicks(text);
  const fence = "`".repeat(Math.max(3, longestRun(t, "`") + 1));
  return `${fence}${lang}\n${t}\n${fence}`;
}
