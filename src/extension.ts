import * as vscode from "vscode";
import { buildReport, resolveProjectDir, Report } from "./parser";
import { renderHtml } from "./panel";

function emptyReport(): Report {
  return {
    projectDir: null,
    found: false,
    totals: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation1h: 0, cost: 0, messages: 0 },
    byModel: [],
    byPrompt: [],
    sessions: 0,
    generatedAt: new Date().toISOString(),
  };
}

function workspaceCwd(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function overridePath(): string | undefined {
  return vscode.workspace.getConfiguration("claudeTokenOptimizer").get<string>("projectsPath");
}

function currentReport(): Report {
  const cwd = workspaceCwd();
  return cwd ? buildReport(cwd, overridePath()) : emptyReport();
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

// Live token-usage indicator in the bottom status bar. Works independently of the
// sidebar panel.
class StatusBar {
  private item: vscode.StatusBarItem;
  private watcher?: vscode.FileSystemWatcher;
  private debounce?: NodeJS.Timeout;

  constructor(private context: vscode.ExtensionContext, private log: vscode.OutputChannel) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = "claudeTokenOptimizer.show";
    // Show visible placeholder text immediately so the item is never blank
    // (a blank status bar item is invisible — the usual "nothing shows" cause).
    this.item.text = "$(symbol-numeric) Claude: …";
    this.item.tooltip = "Claude Code Token Optimizer — loading…";
    context.subscriptions.push(this.item);
    this.item.show();
  }

  start(): void {
    this.update();
    this.setupWatcher();
    this.context.subscriptions.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.setupWatcher();
        this.update();
      })
    );
  }

  private setupWatcher(): void {
    const cwd = workspaceCwd();
    if (!cwd) return;
    const dir = resolveProjectDir(cwd, overridePath());
    if (!dir) return;
    this.watcher?.dispose();
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(dir, "*.jsonl")
    );
    const onChange = () => {
      if (this.debounce) clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.update(), 800);
    };
    this.watcher.onDidChange(onChange);
    this.watcher.onDidCreate(onChange);
    this.watcher.onDidDelete(onChange);
    this.context.subscriptions.push(this.watcher);
  }

  update(): void {
    let r: Report;
    try {
      r = currentReport();
    } catch (err) {
      this.log.appendLine("update() failed: " + String(err));
      this.item.text = "$(symbol-numeric) Claude: error";
      this.item.tooltip = "Token Optimizer error — see Output ▸ Claude Token Optimizer.\n" + String(err);
      this.item.show();
      return;
    }
    this.item.show();
    if (!r.found) {
      const cwd = workspaceCwd();
      this.item.text = "$(symbol-numeric) Claude: —";
      this.item.tooltip = cwd
        ? `No Claude Code transcripts found for:\n${cwd}`
        : "No folder open. Open a folder you've used with Claude Code.";
      this.log.appendLine(`No transcripts. cwd=${cwd ?? "(none)"}`);
      return;
    }
    const t = r.totals;
    const tokens = t.input + t.output + t.cacheRead + t.cacheCreation;
    this.item.text = `$(symbol-numeric) ${fmtTokens(tokens)} tok`;

    const totModel = (m: { input: number; output: number; cacheRead: number; cacheCreation: number }) =>
      m.input + m.output + m.cacheRead + m.cacheCreation;
    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`**Claude Code token usage** — this folder\n\n`);
    md.appendMarkdown(
      `Total: **${tokens.toLocaleString("en-US")}** tokens · ${t.messages} calls · ${r.sessions} session(s)\n\n`
    );
    md.appendMarkdown(
      `| Model | Calls | Tokens |\n| --- | ---: | ---: |\n` +
        r.byModel
          .map((m) => `| ${m.model} | ${m.messages} | ${totModel(m).toLocaleString("en-US")} |`)
          .join("\n")
    );
    md.appendMarkdown(`\n\nClick to open the full dashboard (per-prompt breakdown).`);
    this.item.tooltip = md;
  }
}

class DashboardProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "claudeTokenOptimizer.dashboard";
  private view?: vscode.WebviewView;
  private watcher?: vscode.FileSystemWatcher;
  private debounce?: NodeJS.Timeout;

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === "refresh") this.update();
    });
    this.update();
    this.setupWatcher();
    view.onDidDispose(() => this.watcher?.dispose());
  }

  private setupWatcher(): void {
    const cwd = workspaceCwd();
    if (!cwd) return;
    const dir = resolveProjectDir(cwd, overridePath());
    if (!dir) return;
    this.watcher?.dispose();
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(dir, "*.jsonl")
    );
    const onChange = () => {
      if (this.debounce) clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.update(), 800);
    };
    this.watcher.onDidChange(onChange);
    this.watcher.onDidCreate(onChange);
    this.watcher.onDidDelete(onChange);
    this.context.subscriptions.push(this.watcher);
  }

  update(): void {
    if (!this.view) return;
    this.view.webview.html = renderHtml(currentReport());
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Claude Token Optimizer");
  context.subscriptions.push(log);
  log.appendLine("Activating Claude Token Optimizer @ " + new Date().toISOString());

  const provider = new DashboardProvider(context);
  const statusBar = new StatusBar(context, log);
  try {
    statusBar.start();
  } catch (err) {
    log.appendLine("statusBar.start() failed: " + String(err));
    vscode.window.showErrorMessage("Claude Token Optimizer failed to start: " + String(err));
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DashboardProvider.viewType, provider)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeTokenOptimizer.refresh", () => {
      provider.update();
      statusBar.update();
    })
  );
  // Clicking the status bar item reveals the sidebar dashboard.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeTokenOptimizer.show", () => {
      vscode.commands.executeCommand("claudeTokenOptimizer.dashboard.focus");
      provider.update();
      statusBar.update();
    })
  );
}

export function deactivate(): void {
  /* disposables handle cleanup */
}
