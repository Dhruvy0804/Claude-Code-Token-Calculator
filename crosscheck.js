// Standalone token cross-checker — reads the raw Claude Code / Codex logs and
// recomputes token usage from scratch, so you can confirm the extension's numbers
// without trusting its code. Run:  node crosscheck.js  [folder]
// Defaults to the current folder.
const fs = require("fs");
const path = require("path");
const os = require("os");

const folder = process.argv[2] || process.cwd();
const num = (n) => n.toLocaleString("en-US");
console.log("Folder:", folder, "\n");

// ---------------- CLAUDE ----------------
// Claude logs live in ~/.claude/projects/<folder-with-nonalphanumerics-as-dashes>/
function encode(p) { return p.replace(/[^a-zA-Z0-9]/g, "-"); }
const claudeDir = path.join(os.homedir(), ".claude", "projects", encode(folder));
console.log("== CLAUDE CODE ==");
if (!fs.existsSync(claudeDir)) {
  console.log("  no Claude logs for this folder\n");
} else {
  const files = fs.readdirSync(claudeDir).filter((f) => f.endsWith(".jsonl"));
  const seen = new Set(); // dedup by API message id (a turn is split across many lines)
  let calls = 0, naiveLines = 0, input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
  for (const f of files) {
    for (const line of fs.readFileSync(path.join(claudeDir, f), "utf-8").split("\n")) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== "assistant" || !e.message || !e.message.usage) continue;
      if (e.message.model === "<synthetic>") continue; // local placeholder, 0 tokens
      const u = e.message.usage;
      naiveLines++; // how many raw lines (the inflated count if you DON'T dedup)
      const id = e.message.id || e.uuid;
      if (seen.has(id)) continue; // already counted this response
      seen.add(id);
      calls++;
      input += u.input_tokens || 0;
      output += u.output_tokens || 0;
      cacheRead += u.cache_read_input_tokens || 0;
      cacheWrite += u.cache_creation_input_tokens || 0;
    }
  }
  const total = input + output + cacheRead + cacheWrite;
  console.log("  real model calls (deduped):", calls, " | raw lines before dedup:", naiveLines);
  console.log("  input       :", num(input));
  console.log("  output      :", num(output));
  console.log("  cache read  :", num(cacheRead));
  console.log("  cache write :", num(cacheWrite));
  console.log("  TOTAL TOKENS:", num(total), "\n");
}

// ---------------- CODEX ----------------
// Codex logs live in ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl; each session
// records a cumulative running total — the last one is that session's total.
console.log("== CODEX ==");
const codexRoot = path.join(os.homedir(), ".codex", "sessions");
const rollouts = [];
(function walk(d) {
  let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const full = path.join(d, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) rollouts.push(full);
  }
})(codexRoot);

let cInput = 0, cOutput = 0, cCache = 0, sessions = 0;
const target = path.resolve(folder).toLowerCase();
for (const file of rollouts) {
  let cwd = "", last = null;
  for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "session_meta" && e.payload) cwd = e.payload.cwd || cwd;
    const p = e.payload;
    if (e.type === "event_msg" && p && p.type === "token_count" && p.info && p.info.total_token_usage) {
      last = p.info.total_token_usage; // cumulative; keep overwriting -> ends on session total
    }
  }
  if (!last || !cwd) continue;
  if (path.resolve(cwd).toLowerCase() !== target) continue;
  sessions++;
  cInput += (last.input_tokens || 0) - (last.cached_input_tokens || 0);
  cCache += last.cached_input_tokens || 0;
  cOutput += last.output_tokens || 0;
}
if (!sessions) {
  console.log("  no Codex sessions for this folder");
} else {
  console.log("  sessions    :", sessions);
  console.log("  input       :", num(cInput));
  console.log("  output      :", num(cOutput));
  console.log("  cache read  :", num(cCache));
  console.log("  TOTAL TOKENS:", num(cInput + cOutput + cCache));
}
