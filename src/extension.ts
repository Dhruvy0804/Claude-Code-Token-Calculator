import * as vscode from "vscode";
import { buildReport, resolveProjectDir, Report } from "./parser";
import { buildCodexReport, codexSessionsRoot } from "./codex";
import { renderHtml } from "./panel";

type Source = "claude" | "codex";
const SOURCE_KEY = "tokenSource";

function workspaceCwd(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function overridePath(): string | undefined {
  return vscode.workspace.getConfiguration("claudeTokenOptimizer").get<string>("projectsPath");
}

function getSource(ctx: vscode.ExtensionContext): Source {
  return ctx.workspaceState.get<Source>(SOURCE_KEY) === "codex" ? "codex" : "claude";
}

function setSource(ctx: vscode.ExtensionContext, s: Source): void {
  void ctx.workspaceState.update(SOURCE_KEY, s);
}

function emptyReport(source: Source): Report {
  return {
    projectDir: null,
    found: false,
    totals: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation1h: 0, cost: 0, messages: 0 },
    byModel: [],
    byPrompt: [],
    sessions: 0,
    generatedAt: new Date().toISOString(),
    source,
  };
}

function currentReport(ctx: vscode.ExtensionContext): Report {
  const cwd = workspaceCwd();
  const source = getSource(ctx);
  if (!cwd) return emptyReport(source);
  return source === "codex" ? buildCodexReport(cwd) : buildReport(cwd, overridePath());
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

const totModel = (m: { input: number; output: number; cacheRead: number; cacheCreation: number }) =>
  m.input + m.output + m.cacheRead + m.cacheCreation;

// Live token-usage indicator in the bottom status bar.
class StatusBar {
  private item: vscode.StatusBarItem;

  constructor(private ctx: vscode.ExtensionContext, private log: vscode.OutputChannel) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = "claudeTokenOptimizer.show";
    this.item.text = "$(symbol-numeric) Tokens: …";
    this.item.tooltip = "Token Optimizer — loading…";
    ctx.subscriptions.push(this.item);
    this.item.show();
  }

  update(): void {
    const label = getSource(this.ctx) === "codex" ? "Codex" : "Claude";
    let r: Report;
    try {
      r = currentReport(this.ctx);
    } catch (err) {
      this.log.appendLine("update() failed: " + String(err));
      this.item.text = `$(symbol-numeric) ${label}: error`;
      this.item.tooltip = "Token Optimizer error — see Output ▸ Claude Token Optimizer.\n" + String(err);
      this.item.show();
      return;
    }
    this.item.show();
    if (!r.found) {
      this.item.text = `$(symbol-numeric) ${label}: —`;
      this.item.tooltip = workspaceCwd()
        ? `No ${label} usage found for:\n${workspaceCwd()}\n\nClick to open the dashboard / switch tool.`
        : "No folder open.";
      return;
    }
    const t = r.totals;
    const tokens = totModel(t);
    this.item.text = `$(symbol-numeric) ${label} ${fmtTokens(tokens)} tok`;

    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`**${label} token usage** — this folder\n\n`);
    md.appendMarkdown(
      `Total: **${tokens.toLocaleString("en-US")}** tokens · ${r.sessions} session(s)\n\n`
    );
    md.appendMarkdown(
      `| Model | Tokens |\n| --- | ---: |\n` +
        r.byModel.map((m) => `| ${m.model} | ${totModel(m).toLocaleString("en-US")} |`).join("\n")
    );
    md.appendMarkdown(`\n\nClick to open the dashboard (Claude / Codex toggle inside).`);
    this.item.tooltip = md;
  }
}

class DashboardProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "claudeTokenOptimizer.dashboard";
  private view?: vscode.WebviewView;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly onSourceChange: () => void
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === "refresh") {
        this.onSourceChange();
      } else if (msg?.type === "setSource" && (msg.source === "claude" || msg.source === "codex")) {
        setSource(this.ctx, msg.source);
        this.onSourceChange();
      }
    });
    this.update();
    view.onDidDispose(() => {
      this.view = undefined;
    });
  }

  update(): void {
    if (!this.view) return;
    this.view.webview.html = renderHtml(currentReport(this.ctx));
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Claude Token Optimizer");
  context.subscriptions.push(log);
  log.appendLine("Activating Token Optimizer @ " + new Date().toISOString());

  let statusBar: StatusBar | undefined;
  let provider: DashboardProvider | undefined;
  const refreshAll = () => {
    provider?.update();
    statusBar?.update();
  };

  provider = new DashboardProvider(context, refreshAll);
  statusBar = new StatusBar(context, log);

  try {
    refreshAll();
  } catch (err) {
    log.appendLine("initial refresh failed: " + String(err));
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DashboardProvider.viewType, provider)
  );

  // Watch both Claude and Codex log locations; any change refreshes the view.
  let debounce: NodeJS.Timeout | undefined;
  const onChange = () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(refreshAll, 800);
  };
  const addWatcher = (pattern: vscode.RelativePattern) => {
    const w = vscode.workspace.createFileSystemWatcher(pattern);
    w.onDidChange(onChange);
    w.onDidCreate(onChange);
    w.onDidDelete(onChange);
    context.subscriptions.push(w);
  };

  const setupWatchers = () => {
    const cwd = workspaceCwd();
    if (cwd) {
      const claudeDir = resolveProjectDir(cwd, overridePath());
      if (claudeDir) addWatcher(new vscode.RelativePattern(claudeDir, "*.jsonl"));
    }
    addWatcher(new vscode.RelativePattern(codexSessionsRoot(), "**/rollout-*.jsonl"));
  };
  setupWatchers();

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      setupWatchers();
      refreshAll();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeTokenOptimizer.refresh", refreshAll)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeTokenOptimizer.show", () => {
      vscode.commands.executeCommand("claudeTokenOptimizer.dashboard.focus");
      refreshAll();
    })
  );
  // Toggle command (also handy as a keybinding / command palette entry).
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeTokenOptimizer.toggleSource", () => {
      setSource(context, getSource(context) === "codex" ? "claude" : "codex");
      refreshAll();
    })
  );
}

export function deactivate(): void {
  /* disposables handle cleanup */
}
