import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { Report, ModelStat, PromptStat } from "./parser";

// Codex stores sessions at ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.
// Each file has a `session_meta` event (with the project `cwd`) and a stream of
// `event_msg` events; the `token_count` ones carry `info.total_token_usage`,
// which is a CUMULATIVE running total — so the last one in a file is that
// session's grand total.
export function codexSessionsRoot(): string {
  return path.join(os.homedir(), ".codex", "sessions");
}

interface CodexSession {
  id: string;
  cwd: string;
  startedAt: string;
  model: string;
  input: number; // uncached input (input_tokens - cached_input_tokens)
  cacheRead: number; // cached_input_tokens
  output: number; // output_tokens (includes reasoning)
  total: number; // total_tokens
  turns: number; // number of token_count events
}

function listRolloutFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) {
        out.push(full);
      }
    }
  };
  walk(root);
  return out;
}

function parseSession(file: string): CodexSession | null {
  let content: string;
  try {
    content = fs.readFileSync(file, "utf-8");
  } catch {
    return null;
  }

  let cwd = "";
  let id = path.basename(file);
  let startedAt = "";
  let model = "";
  let lastTotal: any = null;
  let turns = 0;

  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }

    if (e.type === "session_meta" && e.payload) {
      cwd = e.payload.cwd ?? cwd;
      id = e.payload.id ?? id;
      startedAt = e.payload.timestamp ?? e.timestamp ?? startedAt;
      continue;
    }

    // Capture the model wherever it appears (turn context, etc.).
    const p = e.payload;
    if (p && typeof p === "object" && typeof p.model === "string") {
      model = p.model;
    }

    if (e.type === "event_msg" && p?.type === "token_count" && p.info?.total_token_usage) {
      lastTotal = p.info.total_token_usage;
      turns += 1;
    }
  }

  if (!lastTotal) return null; // no usage recorded

  const inputTotal = lastTotal.input_tokens ?? 0;
  const cached = lastTotal.cached_input_tokens ?? 0;
  const output = lastTotal.output_tokens ?? 0;
  const total = lastTotal.total_tokens ?? inputTotal + output;

  return {
    id,
    cwd,
    startedAt,
    model: model || "codex",
    input: Math.max(0, inputTotal - cached),
    cacheRead: cached,
    output,
    total,
    turns,
  };
}

function sessionLabel(s: CodexSession): string {
  const base = s.cwd ? path.basename(s.cwd) : "session";
  let when = s.startedAt;
  try {
    if (s.startedAt) when = new Date(s.startedAt).toLocaleString();
  } catch {
    /* keep raw */
  }
  return when ? `${base} · ${when}` : base;
}

export function buildCodexReport(workspaceCwd: string): Report {
  const generatedAt = new Date().toISOString();
  const root = codexSessionsRoot();
  const target = path.resolve(workspaceCwd).toLowerCase();

  if (!fs.existsSync(root)) {
    return emptyCodexReport(generatedAt);
  }

  const files = listRolloutFiles(root);
  const sessions: CodexSession[] = [];
  for (const f of files) {
    const s = parseSession(f);
    if (!s || !s.cwd) continue;
    if (path.resolve(s.cwd).toLowerCase() === target) sessions.push(s);
  }

  if (!sessions.length) {
    return { ...emptyCodexReport(generatedAt), found: false, projectDir: root };
  }

  const totals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation1h: 0, cost: 0, messages: 0 };
  const byModel = new Map<string, ModelStat>();
  const rows: PromptStat[] = [];

  for (const s of sessions) {
    totals.input += s.input;
    totals.output += s.output;
    totals.cacheRead += s.cacheRead;
    totals.messages += s.turns;

    let ms = byModel.get(s.model);
    if (!ms) {
      ms = {
        model: s.model,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheCreation: 0,
        cacheCreation1h: 0,
        messages: 0,
        cost: 0,
      };
      byModel.set(s.model, ms);
    }
    ms.input += s.input;
    ms.output += s.output;
    ms.cacheRead += s.cacheRead;
    ms.messages += s.turns;

    rows.push({
      promptId: s.id,
      text: sessionLabel(s),
      model: s.model,
      timestamp: s.startedAt,
      input: s.input,
      output: s.output,
      cacheRead: s.cacheRead,
      cacheCreation: 0,
      cacheCreation1h: 0,
      messages: s.turns,
      cost: 0,
    });
  }

  const tot = (u: { input: number; output: number; cacheRead: number; cacheCreation: number }) =>
    u.input + u.output + u.cacheRead + u.cacheCreation;
  const byModelArr = [...byModel.values()].sort((a, b) => tot(b) - tot(a));
  rows.sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));

  return {
    projectDir: root,
    found: true,
    totals,
    byModel: byModelArr,
    byPrompt: rows,
    sessions: sessions.length,
    generatedAt,
    source: "codex",
  };
}

function emptyCodexReport(generatedAt: string): Report {
  return {
    projectDir: null,
    found: false,
    totals: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation1h: 0, cost: 0, messages: 0 },
    byModel: [],
    byPrompt: [],
    sessions: 0,
    generatedAt,
    source: "codex",
  };
}
