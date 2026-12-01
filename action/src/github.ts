/**
 * The pull-request comment through GitHub's REST API, with `fetch` and the job's token (no Octokit). The only module
 * of the Action that opens a connection; the Actions cache goes through GitHub's toolkit (`index.ts`). The token is
 * sent to the API host only and never printed.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitHubOptions {
  token: string;
  /** `GITHUB_API_URL` (GitHub Enterprise Server has its own). */
  apiUrl: string;
  /** `owner/name`. */
  repository: string;
  fetch: Fetch;
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`GitHub answered ${status} to ${path}`);
  }
}

interface IssueComment {
  id: number;
  body?: string | null;
  user?: { login?: string; type?: string } | null;
}

/** The author of the default `GITHUB_TOKEN`'s comments (that token cannot call `GET /user`). */
export const ACTIONS_BOT = "github-actions[bot]";
const PER_PAGE = 100;
/** Comments read at most when looking for this suite's (100 pages of 100). */
const MAX_PAGES = 100;
const TIMEOUT_MS = 30_000;

export class GitHub {
  constructor(private readonly o: GitHubOptions) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.o.fetch(`${this.o.apiUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.o.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ci-failure-triage-action",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new GitHubError(res.status, `${method} ${path.split("?")[0]}`);
    }
    return (await res.json()) as T;
  }

  /**
   * Whose comments to look for: the token's user when it may ask (a personal token), else null: the job's token and a
   * GitHub App's token cannot call `GET /user`, and both comment as a bot.
   */
  async author(): Promise<string | null> {
    try {
      const user = await this.call<{ login?: unknown }>("GET", "/user");
      return typeof user.login === "string" && user.login ? user.login : null;
    } catch (e) {
      if (e instanceof GitHubError) return null;
      throw e;
    }
  }

  /**
   * The oldest comment whose first line is `marker`, by `author`; without one, by a bot (`github-actions[bot]` first,
   * then a GitHub App's `<name>[bot]`). A person's comment is never edited.
   */
  async findComment(issue: number, marker: string, author: string | null): Promise<number | null> {
    let appBot: number | null = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const list = await this.call<IssueComment[]>("GET", `/repos/${this.o.repository}/issues/${issue}/comments?per_page=${PER_PAGE}&page=${page}`);
      for (const c of list) {
        if (typeof c.body !== "string" || c.body.split("\n", 1)[0]!.trim() !== marker) continue;
        const login = c.user?.login ?? "";
        if (author !== null) {
          if (login === author) return c.id;
        } else if (login === ACTIONS_BOT) return c.id;
        else if (c.user?.type === "Bot" && login.endsWith("[bot]")) appBot ??= c.id;
      }
      if (list.length < PER_PAGE) break;
    }
    return appBot;
  }

  async createComment(issue: number, body: string): Promise<number> {
    const c = await this.call<IssueComment>("POST", `/repos/${this.o.repository}/issues/${issue}/comments`, { body });
    return c.id;
  }

  async updateComment(id: number, body: string): Promise<void> {
    await this.call<IssueComment>("PATCH", `/repos/${this.o.repository}/issues/comments/${id}`, { body });
  }
}

export type CommentOutcome = "created" | "updated" | "not-needed";

/**
 * One comment per suite: edit this suite's comment, or create one. With `onlyIfWorthy`, a pull request without one
 * gets a comment only when this run has failures or retry flakes; an existing one is always brought up to date (a
 * clean push turns it into "All N tests passed").
 */
export async function upsertComment(
  gh: GitHub,
  args: { issue: number; marker: string; body: string; onlyIfWorthy: boolean; worthy: boolean },
): Promise<CommentOutcome> {
  const author = await gh.author();
  const existing = await gh.findComment(args.issue, args.marker, author);
  if (existing !== null) {
    await gh.updateComment(existing, args.body);
    return "updated";
  }
  if (args.onlyIfWorthy && !args.worthy) return "not-needed";
  await gh.createComment(args.issue, args.body);
  return "created";
}
