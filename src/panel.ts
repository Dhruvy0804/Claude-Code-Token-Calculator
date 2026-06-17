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

function promptRows(prompts: PromptStat[]): string {
  if (!prompts.length) return `<tr><td colspan="4" class="empty">No prompts yet.</td></tr>`;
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
  if (!report.found) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${styles()}</head>
      <body>
        <div class="notice">
          <h3>No Claude Code transcripts found</h3>
          <p>This folder has no recorded Claude Code sessions yet, or the transcripts
          live somewhere else.</p>
          <p>Open this folder in Claude Code and run a prompt, then hit refresh.
          You can also set <code>claudeTokenOptimizer.projectsPath</code> if your
          <code>~/.claude/projects</code> is in a non-standard location.</p>
          <button class="refresh-btn">Refresh</button>
        </div>
        ${script()}
      </body></html>`;
  }

  const t = report.totals;
  const total = totalTokens(t);

  return `<!DOCTYPE html><html><head><meta charset="utf-8">${styles()}</head>
    <body>
      <div class="header">
        <div class="totaltokens">${fmtNum(total)}</div>
        <div class="sub">total tokens · ${fmtNum(t.messages)} model calls · ${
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
          <th>Model</th><th class="num">Calls</th><th class="num">Input</th>
          <th class="num">Output</th><th class="num">Cache</th><th class="num">Total</th>
        </tr></thead>
        <tbody>${modelRows(report.byModel)}</tbody>
      </table>

      <h2>By prompt <span class="hint">(most recent first)</span></h2>
      <table>
        <thead><tr>
          <th>Prompt</th><th class="num">Calls</th><th class="num">Model</th><th class="num">Tokens</th>
        </tr></thead>
        <tbody>${promptRows(report.byPrompt)}</tbody>
      </table>

      <div class="foot">
        Tokens = input + output + cache read + cache write. Updated ${new Date(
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
    .header { margin-bottom: 12px; }
    .totaltokens { font-size: 30px; font-weight: 700; color: var(--vscode-charts-blue, #4ea1ff); }
    .sub { color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
    button { background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      border: none; padding: 4px 10px; border-radius: 3px; cursor: pointer; }
    button:hover { background: var(--vscode-button-hoverBackground); }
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
      if (target && target.closest && target.closest('.refresh-btn')) {
        vscode.postMessage({ type: 'refresh' });
      }
    });
  </script>`;
}
