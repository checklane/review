// The GitHub REST calls the action makes, with `contents: read` and
// `pull-requests: write` and nothing more.

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface PullRequest {
  number: number;
  title: string;
  body: string | null;
  draft: boolean;
  head: { sha: string; repo: { full_name: string } | null };
  base: { sha: string; repo: { full_name: string } };
}

export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface Comment {
  id: number;
  body: string;
  user: { type: string } | null;
}

export interface LineComment {
  path: string;
  line: number;
  side: "RIGHT";
  start_line?: number;
  start_side?: "RIGHT";
  body: string;
}

export class GitHub {
  private token: string;
  private repository: string;
  private api: string;

  constructor(token: string, repository: string, api = "https://api.github.com") {
    this.token = token;
    this.repository = repository;
    this.api = api.replace(/\/$/, "");
  }

  private async request(path: string, init: { method?: string; accept?: string; body?: unknown } = {}): Promise<Response> {
    const method = init.method ?? "GET";
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`${this.api}/repos/${this.repository}${path}`, {
        method,
        headers: {
          Accept: init.accept ?? "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "User-Agent": "checklane-review-action",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(120_000),
      });
      if (response.ok) return response;
      // Only reads are repeated: a post that failed may still have landed.
      if (method === "GET" && response.status >= 500 && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }
      const text = await response.text();
      throw new GitHubError(response.status, `GitHub answered ${response.status} to ${method} ${path.split("?")[0]}: ${text.slice(0, 300)}`);
    }
  }

  private async json<T>(path: string, init?: Parameters<GitHub["request"]>[1]): Promise<T> {
    return (await (await this.request(path, init)).json()) as T;
  }

  private async pages<T>(path: string, most: number): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; items.length < most; page++) {
      const batch = await this.json<T[]>(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) break;
    }

    return items;
  }

  pullRequest(number: number): Promise<PullRequest> {
    return this.json(`/pulls/${number}`);
  }

  // GitHub lists 3000 files at most.
  changedFiles(number: number): Promise<ChangedFile[]> {
    return this.pages(`/pulls/${number}/files`, 3000);
  }

  // A file's text at a commit, or undefined when there is none.
  async file(path: string, ref: string): Promise<string | undefined> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    try {
      const response = await this.request(`/contents/${encoded}?ref=${ref}`, { accept: "application/vnd.github.raw+json" });
      // A folder, or a symlink to one, answers with JSON instead.
      if (response.headers.get("content-type")?.includes("application/json")) return undefined;
      return await response.text();
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
  }

  async tree(sha: string): Promise<string[]> {
    const tree = await this.json<{ tree: { path: string; type: string; mode: string }[] }>(`/git/trees/${sha}?recursive=1`);
    return tree.tree.filter((entry) => entry.type === "blob" && entry.mode !== "120000").map((entry) => entry.path);
  }

  async tarball(sha: string): Promise<ReadableStream<Uint8Array>> {
    const response = await this.request(`/tarball/${sha}`);
    if (!response.body) throw new Error("GitHub sent an empty tarball.");
    return response.body;
  }

  comments(number: number): Promise<Comment[]> {
    return this.pages(`/issues/${number}/comments`, 3000);
  }

  comment(id: number): Promise<Comment> {
    return this.json(`/issues/comments/${id}`);
  }

  createComment(number: number, body: string): Promise<Comment> {
    return this.json(`/issues/${number}/comments`, { method: "POST", body: { body } });
  }

  updateComment(id: number, body: string): Promise<Comment> {
    return this.json(`/issues/comments/${id}`, { method: "PATCH", body: { body } });
  }

  async createReview(number: number, commit: string, comments: LineComment[]): Promise<void> {
    await this.request(`/pulls/${number}/reviews`, {
      method: "POST",
      body: { commit_id: commit, event: "COMMENT", comments },
    });
  }
}
