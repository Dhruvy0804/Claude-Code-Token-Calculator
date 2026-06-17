import { Report, ModelStat, PromptStat } from "./parser";

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function totalTokens(u: { input: number; output: number; cacheRead: number; cacheCreation: number }): number {
  return u.input + u.output + u.cacheRead + u.cacheCreation;
}

function tabs(active: "claude" | "codex"): string {
  const t = (id: string, label: string) =>
    `<button class="tab ${active === id ? "active" : ""}" data-source="${id}">${label}</button>`;
  return `<div class="tabs">${t("claude", "Claude Code")}${t("codex", "Codex")}</div>`;
}

function modelRows(models: ModelStat[]): string {
  if (!models.length) return `<tr><td colspan="6" class="empty">No usage yet.</td></tr>`;
  return models
    .map(
      (m) => `<tr>
        <td class="model">${esc(m.model)}</td>
        <td class="num">${fmtNum(m.messages)}</td>
        <td class="num">${fmtNum(m.input)}</td>
        <td class="num">${fmtNum(m.output)}</td>
        <td class="num cache">${fmtNum(m.cacheRead + m.cacheCreation)}</td>
        <td class="num total">${fmtNum(totalTokens(m))}</td>
      </tr>`
    )
    .join("");
}

function promptRows(prompts: PromptStat[], firstColLabel: string): string {
  if (!prompts.length)
    return `<tr><td colspan="4" class="empty">No ${firstColLabel.toLowerCase()}s yet.</td></tr>`;
  return prompts
    .map((p) => {
      return `<tr>
        <td class="prompt" title="${esc(p.text)}">${esc(p.text.slice(0, 90))}${
        p.text.length > 90 ? "…" : ""
      }</td>
        <td class="num">${fmtNum(p.messages)}</td>
        <td class="num">${esc(p.model)}</td>
        <td class="num total">${fmtNum(totalTokens(p))}</td>
      </tr>`;
    })
    .join("");
}

export function renderHtml(report: Report): string {
  const source = report.source === "codex" ? "codex" : "claude";
  const toolName = source === "codex" ? "Codex" : "Claude Code";
  // Codex logs cumulative usage per session, not per prompt.
  const rowNoun = source === "codex" ? "Session" : "Prompt";
  const callsNoun = source === "codex" ? "Turns" : "Calls";

  if (!report.found) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${styles()}</head>
      <body>
        ${tabs(source)}
        <div class="notice">
          <h3>No ${esc(toolName)} usage found</h3>
          <p>This folder has no recorded ${esc(toolName)} sessions yet, or the logs
          live somewhere else. Open this folder in ${esc(toolName)}, run a prompt,
          then refresh.</p>
          <button class="refresh-btn">Refresh</button>
        </div>
        ${script()}
      </body></html>`;
  }

  const t = report.totals;
  const total = totalTokens(t);

  return `<!DOCTYPE html><html><head><meta charset="utf-8">${styles()}</head>
    <body>
      ${tabs(source)}
      <div class="header">
        <div class="totaltokens">${fmtNum(total)}</div>
        <div class="sub">total ${esc(toolName)} tokens · ${fmtNum(t.messages)} ${callsNoun.toLowerCase()} · ${
    report.sessions
  } session(s)</div>
        <button class="refresh-btn">↻ Refresh</button>
      </div>

      <div class="cards">
        <div class="card"><div class="k">Input</div><div class="v">${fmtNum(t.input)}</div></div>
        <div class="card"><div class="k">Output</div><div class="v">${fmtNum(t.output)}</div></div>
        <div class="card"><div class="k">Cache read</div><div class="v">${fmtNum(
          t.cacheRead
        )}</div></div>
        <div class="card"><div class="k">Cache write</div><div class="v">${fmtNum(
          t.cacheCreation
        )}</div></div>
      </div>

      <h2>By model</h2>
      <table>
        <thead><tr>
          <th>Model</th><th class="num">${callsNoun}</th><th class="num">Input</th>
          <th class="num">Output</th><th class="num">Cache</th><th class="num">Total</th>
        </tr></thead>
        <tbody>${modelRows(report.byModel)}</tbody>
      </table>

      <h2>By ${rowNoun.toLowerCase()} <span class="hint">(most recent first)</span></h2>
      <table>
        <thead><tr>
          <th>${rowNoun}</th><th class="num">${callsNoun}</th><th class="num">Model</th><th class="num">Tokens</th>
        </tr></thead>
        <tbody>${promptRows(report.byPrompt, rowNoun)}</tbody>
      </table>

      <div class="foot">
        Tokens = input + output + cache. Updated ${new Date(
          report.generatedAt
        ).toLocaleTimeString()}.
      </div>
      ${script()}
    </body></html>`;
}

function styles(): string {
  return `<style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
      padding: 10px; font-size: 12px; }
    .tabs { display: flex; gap: 4px; margin-bottom: 12px; }
    .tab { background: transparent; color: var(--vscode-foreground); border: none;
      border-bottom: 2px solid transparent; padding: 5px 10px; cursor: pointer; opacity: 0.7; }
    .tab.active { border-bottom-color: var(--vscode-focusBorder, #4ea1ff); opacity: 1; font-weight: 600; }
    .tab:hover { opacity: 1; }
    .header { margin-bottom: 12px; }
    .totaltokens { font-size: 30px; font-weight: 700; color: var(--vscode-charts-blue, #4ea1ff); }
    .sub { color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
    button.refresh-btn { background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      border: none; padding: 4px 10px; border-radius: 3px; cursor: pointer; }
    button.refresh-btn:hover { background: var(--vscode-button-hoverBackground); }
    .cards { display: flex; gap: 6px; margin-bottom: 14px; flex-wrap: wrap; }
    .card { flex: 1; min-width: 70px; background: var(--vscode-editorWidget-background);
      border: 1px solid var(--vscode-widget-border, transparent); border-radius: 4px; padding: 6px 8px; }
    .card .k { color: var(--vscode-descriptionForeground); font-size: 10px; text-transform: uppercase; }
    .card .v { font-size: 15px; font-weight: 600; }
    h2 { font-size: 13px; margin: 14px 0 4px; border-bottom: 1px solid var(--vscode-widget-border, #333);
      padding-bottom: 3px; }
    .hint { font-weight: 400; color: var(--vscode-descriptionForeground); font-size: 10px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 3px 6px; border-bottom: 1px solid var(--vscode-widget-border, #2a2a2a); }
    th { color: var(--vscode-descriptionForeground); font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .total { font-weight: 600; }
    .cache { color: var(--vscode-descriptionForeground); }
    .model { font-family: var(--vscode-editor-font-family); }
    .prompt { max-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .empty { color: var(--vscode-descriptionForeground); font-style: italic; }
    .notice { padding: 16px; }
    .notice code { background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
    .foot { margin-top: 16px; color: var(--vscode-descriptionForeground); font-size: 10px; line-height: 1.5; }
  </style>`;
}

function script(): string {
  return `<script>
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', function (e) {
      const target = e.target;
      if (!target || !target.closest) return;
      if (target.closest('.refresh-btn')) {
        vscode.postMessage({ type: 'refresh' });
        return;
      }
      const tab = target.closest('.tab');
      if (tab) {
        vscode.postMessage({ type: 'setSource', source: tab.getAttribute('data-source') });
      }
    });
  </script>`;
}
