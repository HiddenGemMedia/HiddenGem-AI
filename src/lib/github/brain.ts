// Read-only access to HiddenGem's "brain" repo (company/team doctrine) so both
// the client chat agent and the Operations Agent (Jarvis) can read it live.
//
// Live-read by design: the repo is updated frequently, so nothing is synced or
// embedded - every call hits GitHub through short in-memory caches, so the
// agents always see the current contents without a sync job going stale.
//
// Auth: a fine-grained Personal Access Token with READ-ONLY "Contents" on ONLY
// this repo, in GITHUB_BRAIN_TOKEN. Never a classic/broad token. Server-side
// only (never NEXT_PUBLIC) so it is never shipped to the browser. Edge-safe:
// uses fetch only, no Node APIs, so the edge chat route bundles it fine.

const REPO = process.env.GITHUB_BRAIN_REPO || "hgmwebteam/hiddengem-brain";
const BRANCH = process.env.GITHUB_BRAIN_BRANCH || "main";
const API = "https://api.github.com";
const TREE_TTL_MS = 5 * 60 * 1000;   // file listing
const FILE_TTL_MS = 5 * 60 * 1000;   // file contents
const MAX_FILE_CHARS = 12_000;       // per-file cap injected into a tool result
const SNIPPET_CHARS = 400;
const MAX_SEARCH_FILES = 60;         // bound the corpus a search will fetch

// Only these extensions are treated as readable text (for search + listing).
const TEXT_RE = /\.(md|mdx|markdown|txt|json|ya?ml|csv|tsv|html?)$/i;

type TreeEntry = { path: string; type: string; size?: number };
let _treeCache: { entries: TreeEntry[]; at: number } | null = null;
const _fileCache = new Map<string, { text: string; at: number }>();

function token(): string | null {
  const t = process.env.GITHUB_BRAIN_TOKEN;
  return t && t.trim() ? t.trim() : null;
}

function headers(raw = false): Record<string, string> {
  return {
    Authorization: `Bearer ${token()}`,
    Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "hiddengem-ai",
  };
}

async function fetchTree(): Promise<TreeEntry[]> {
  if (_treeCache && Date.now() - _treeCache.at < TREE_TTL_MS) return _treeCache.entries;
  const res = await fetch(`${API}/repos/${REPO}/git/trees/${encodeURIComponent(BRANCH)}?recursive=1`, {
    headers: headers(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub tree ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { tree?: TreeEntry[]; truncated?: boolean };
  const entries = (json.tree ?? []).filter((e) => e.type === "blob");
  _treeCache = { entries, at: Date.now() };
  return entries;
}

async function fetchFile(path: string): Promise<string | null> {
  const cached = _fileCache.get(path);
  if (cached && Date.now() - cached.at < FILE_TTL_MS) return cached.text;
  const res = await fetch(`${API}/repos/${REPO}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(BRANCH)}`, {
    headers: headers(true),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub file ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  _fileCache.set(path, { text, at: Date.now() });
  return text;
}

export type BrainQuery = { path?: string; query?: string; max_results?: number };

/**
 * The full JARVIS.md operating doctrine, pulled live from the brain. This is the
 * team's source-of-truth instruction file for Jarvis (identity, voice, standards,
 * request routing), so it is injected wholesale as the foundation of the agent's
 * system prompt - edit JARVIS.md in the repo and the agent's behavior updates.
 * Returns "" when the repo isn't connected/reachable or the file is missing.
 */
export async function getJarvisDoctrine(): Promise<string> {
  if (!token()) return "";
  try {
    const text = await fetchFile("JARVIS.md");
    return text && text.trim() ? text : "";
  } catch {
    return "";
  }
}

/**
 * A prompt-ready section listing the brain's files + a directive to consult and
 * apply them. Injected into both agents' system prompts so they actually USE
 * the doctrine when producing output (rather than only if they think to call
 * the tool). Returns "" when the repo isn't connected or can't be read - never
 * throws, so it can't break prompt assembly.
 */
export async function getBrainIndexSection(): Promise<string> {
  if (!token()) return "";
  try {
    const entries = await fetchTree();
    const files = entries.filter((e) => TEXT_RE.test(e.path)).map((e) => e.path);
    if (!files.length) return "";
    return `\n\n## HiddenGem Media Brain - our team doctrine (use it to shape every output)\nHiddenGem Media's living playbooks, SOPs, strategy, standards, and voice live in a repo you can read with the \`read_brain\` tool. Before you produce any recommendation, strategy, plan, analysis, or written deliverable for the user, consult the relevant brain file(s) with read_brain and ground your output in how HiddenGem Media actually operates - our methods, standards, and tone - not generic marketing advice. If a client's own data and the brain conflict, follow the data and note the difference. These files are available now:\n${files.map((f) => `- ${f}`).join("\n")}`;
  } catch {
    return "";
  }
}

/**
 * One entry point both agent tools call. Returns plain JSON the model reads.
 *  - path given   → that file's contents (capped)
 *  - query given  → keyword matches across the text files, with snippets
 *  - neither      → the file index (so the model can pick what to read)
 */
export async function runBrainQuery(input: BrainQuery): Promise<Record<string, unknown>> {
  if (!token()) {
    return { error: "The team brain repo isn't connected yet (GITHUB_BRAIN_TOKEN is not set). Tell an admin.", repo: REPO };
  }

  try {
    // 1) Read a specific file
    if (input.path && input.path.trim()) {
      const p = input.path.trim().replace(/^\/+/, "");
      const text = await fetchFile(p);
      if (text == null) return { path: p, found: false, message: "No such file in the brain repo. Call read_brain with no path to list files." };
      const truncated = text.length > MAX_FILE_CHARS;
      return { path: p, repo: REPO, content: truncated ? text.slice(0, MAX_FILE_CHARS) + "\n…[truncated]" : text, truncated };
    }

    const entries = await fetchTree();
    const textFiles = entries.filter((e) => TEXT_RE.test(e.path)).map((e) => e.path);

    // 2) Keyword search across the text files
    if (input.query && input.query.trim()) {
      const terms = input.query.toLowerCase().split(/\s+/).filter(Boolean);
      const limit = Math.min(input.max_results ?? 8, 20);
      const corpus = textFiles.slice(0, MAX_SEARCH_FILES);
      const contents = await Promise.all(corpus.map(async (p) => ({ path: p, text: (await fetchFile(p)) ?? "" })));
      const matches: Array<{ path: string; snippet: string }> = [];
      for (const { path, text } of contents) {
        const lower = text.toLowerCase();
        const hitAt = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
        if (hitAt === undefined) continue;
        const start = Math.max(0, hitAt - SNIPPET_CHARS / 2);
        matches.push({ path, snippet: text.slice(start, start + SNIPPET_CHARS).trim() });
        if (matches.length >= limit) break;
      }
      return {
        repo: REPO,
        query: input.query,
        matches,
        note: matches.length ? "Call read_brain with a `path` from these matches to read the full file." : "No matches. Call read_brain with no arguments to see all files.",
        files_searched: corpus.length,
      };
    }

    // 3) Default: list the files so the model knows what's available
    return {
      repo: REPO,
      branch: BRANCH,
      files: textFiles,
      total_files: entries.length,
      note: "Call read_brain with a `path` to read a file, or a `query` to keyword-search across them.",
    };
  } catch (e) {
    return { error: `Couldn't read the brain repo: ${e instanceof Error ? e.message : String(e)}`, repo: REPO };
  }
}
