/**
 * Names the CLI must not contain outside the files allowed to open a connection (`post.ts`, `summary/*.ts`, when
 * their flags are set): `no-network.test.ts` checks the source with it and `dist.test.ts` the file npm ships.
 */
export const CLI_BANNED: (string | RegExp)[] = [
  "fetch(",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "node:http",
  "node:https",
  "node:http2",
  "node:net",
  "node:tls",
  "node:dns",
  "node:dgram",
  "node:child_process",
  "node:worker_threads",
  /from\s+["'](?:http|https|http2|net|tls|dns|dgram|child_process)["']/,
  "import(",
  "require(",
  "eval(",
  "new Function",
  "process.binding",
];

export const found = (text: string, word: string | RegExp) => (typeof word === "string" ? text.includes(word) : word.test(text));
