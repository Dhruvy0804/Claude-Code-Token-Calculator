import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { Usage, costForUsage } from "./pricing";

export interface ModelStat extends Usage {
  model: string;
  messages: number;
  cost: number;
}

export interface PromptStat extends Usage {
  promptId: string;
  text: string;
  model: string; // model of the first assistant reply (best-effort)
  timestamp: string;
  messages: number;
  cost: number;
}

export interface Report {
  projectDir: string | null;
  found: boolean;
  totals: Usage & { cost: number; messages: number };
  byModel: ModelStat[];
  byPrompt: PromptStat[];
  sessions: number;
  generatedAt: string;
  source?: "claude" | "codex";
}

function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation1h: 0 };
}

function addUsage(target: Usage, u: Usage): void {
  target.input += u.input;
  target.output += u.output;
  target.cacheRead += u.cacheRead;
  target.cacheCreation += u.cacheCreation;
  target.cacheCreation1h += u.cacheCreation1h;
}

// Claude Code encodes the project cwd into a folder name by replacing every
// character that isn't a letter or digit with a hyphen. e.g.
//   c:\Users\Dhruv Garg\OneDrive\Desktop\claude_code_token
//   -> c--Users-Dhruv-Garg-OneDrive-Desktop-claude-code-token
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

export function projectsRoot(override?: string): string {
  if (override && override.trim()) {
    return override.trim();
  }
  return path.join(os.homedir(), ".claude", "projects");
}

// Resolve the transcript directory for a workspace folder. Prefers the encoded
// name; if that doesn't exist, scans every project dir and matches on the `cwd`
// field recorded inside the transcripts (robust against encoding edge cases).
export function resolveProjectDir(workspaceCwd: string, override?: string): string | null {
  const root = projectsRoot(override);
  if (!fs.existsSync(root)) {
    return null;
  }
  const encoded = path.join(root, encodeProjectDir(workspaceCwd));
  if (fs.existsSync(encoded)) {
    return encoded;
  }
  const target = path.resolve(workspaceCwd).toLowerCase();
  let dirs: string[];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const full = path.join(root, d);
    let files: string[];
    try {
      if (!fs.statSync(full).isDirectory()) continue;
      files = fs.readdirSync(full).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      const cwd = firstCwd(path.join(full, f));
      if (cwd && path.resolve(cwd).toLowerCase() === target) {
        return full;
      }
    }
  }
  return null;
}

function firstCwd(file: string): string | null {
  try {
    const content = fs.readFileSync(file, "utf-8");
    for (const line of content.split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (typeof e.cwd === "string") return e.cwd;
      } catch {
        /* skip malformed line */
      }
    }
  } catch {
    /* unreadable file */
  }
  return null;
}

function extractPromptText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block && typeof block === "object" && (block as any).type === "text") {
        parts.push((block as any).text ?? "");
      }
    }
    if (parts.length) return parts.join("\n");
  }
  return null;
}

function usageFromMessage(usage: any): Usage {
  const cacheCreation = usage.cache_creation_input_tokens ?? 0;
  const cc = usage.cache_creation ?? {};
  const cacheCreation1h = cc.ephemeral_1h_input_tokens ?? 0;
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheCreation,
    cacheCreation1h,
  };
}

export function buildReport(workspaceCwd: string, override?: string): Report {
  const generatedAt = new Date().toISOString();
  const dir = resolveProjectDir(workspaceCwd, override);
  if (!dir) {
    return {
      projectDir: null,
      found: false,
      totals: { ...emptyUsage(), cost: 0, messages: 0 },
      byModel: [],
      byPrompt: [],
      sessions: 0,
      generatedAt,
      source: "claude",
    };
  }

  const byModel = new Map<string, ModelStat>();
  const byPrompt = new Map<string, PromptStat>();
  const totals: Usage & { cost: number; messages: number } = {
    ...emptyUsage(),
    cost: 0,
    messages: 0,
  };

  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    /* unreadable */
  }

  // A single assistant turn (one API request) is written as multiple JSONL lines
  // — one per content block (text, tool_use, thinking) — and the SAME usage block
  // is repeated on each. Dedup by the API message id (`msg_…`) so each real
  // response is counted exactly once. Also dedups messages replayed into a resumed
  // session's file.
  const seenMsgIds = new Set<string>();

  for (const file of files) {
    let content: string;
    try {
      content = fs.readFileSync(path.join(dir, file), "utf-8");
    } catch {
      continue;
    }

    // Track the most recent user prompt in this session so assistant usage can
    // be attributed to the prompt that triggered it.
    let curPromptId: string | null = null;
    let curPromptText = "";
    let curPromptTs = "";

    for (const line of content.split("\n")) {
      if (!line.trim()) continue;
      let e: any;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }

      if (e.type === "user" && e.message) {
        const text = extractPromptText(e.message.content);
        // Real user prompts carry a promptId and text; tool results do not.
        if (text !== null && e.promptId) {
          curPromptId = e.promptId;
          curPromptText = text.replace(/\s+/g, " ").trim();
          curPromptTs = e.timestamp ?? "";
        }
        continue;
      }

      if (e.type === "assistant" && e.message?.usage) {
        const model: string = e.message.model ?? "unknown";
        // `<synthetic>` messages are local placeholders Claude Code generates
        // (e.g. "Prompt is too long", "No response requested"). They are not real
        // model calls and carry zero tokens — skip them entirely.
        if (model === "<synthetic>") continue;
        // Count each unique API response once (see seenMsgIds note above).
        const msgId: string = e.message.id ?? e.uuid ?? "";
        if (msgId) {
          if (seenMsgIds.has(msgId)) continue;
          seenMsgIds.add(msgId);
        }
        const u = usageFromMessage(e.message.usage);
        const cost = costForUsage(model, u);

        addUsage(totals, u);
        totals.cost += cost;
        totals.messages += 1;

        let ms = byModel.get(model);
        if (!ms) {
          ms = { model, ...emptyUsage(), messages: 0, cost: 0 };
          byModel.set(model, ms);
        }
        addUsage(ms, u);
        ms.cost += cost;
        ms.messages += 1;

        const pid = curPromptId ?? `${file}:orphan`;
        let ps = byPrompt.get(pid);
        if (!ps) {
          ps = {
            promptId: pid,
            text: curPromptText || "(no prompt text captured)",
            model,
            timestamp: curPromptTs,
            ...emptyUsage(),
            messages: 0,
            cost: 0,
          };
          byPrompt.set(pid, ps);
        }
        addUsage(ps, u);
        ps.cost += cost;
        ps.messages += 1;
      }
    }
  }

  const tot = (u: Usage) => u.input + u.output + u.cacheRead + u.cacheCreation;
  const byModelArr = [...byModel.values()].sort((a, b) => tot(b) - tot(a));
  // Prompts: most recent first (by timestamp). Entries without a timestamp sort last.
  const byPromptArr = [...byPrompt.values()].sort((a, b) =>
    (b.timestamp || "").localeCompare(a.timestamp || "")
  );

  return {
    projectDir: dir,
    found: true,
    totals,
    byModel: byModelArr,
    byPrompt: byPromptArr,
    sessions: files.length,
    generatedAt,
    source: "claude",
  };
}
