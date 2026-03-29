import * as vscode from 'vscode';
import { CallTreeHoverProvider } from './hoverProvider';
import { CallTreeWebviewProvider } from './webviewProvider';

const SUPPORTED_LANGUAGES = [
  'javascript',
  'typescript',
  'javascriptreact',
  'typescriptreact',
];

let statusBarItem: vscode.StatusBarItem;

/** Shared output channel for diagnostics. */
export let outputChannel: vscode.OutputChannel;

/**
 * Called when the extension is activated.
 */
export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('Call Tree');
  context.subscriptions.push(outputChannel);
  outputChannel.appendLine('Call Tree extension activated.');

  const hoverProvider = new CallTreeHoverProvider(outputChannel);
  const webviewProvider = new CallTreeWebviewProvider(context.extensionUri);

  // Register hover provider for all supported languages
  for (const lang of SUPPORTED_LANGUAGES) {
    context.subscriptions.push(
      vscode.languages.registerHoverProvider({ language: lang }, hoverProvider)
    );
  }

  // Debug command — confirms extension is active and dumps available hierarchy commands
  context.subscriptions.push(
    vscode.commands.registerCommand('callTree.debug', async () => {
      const editor = vscode.window.activeTextEditor;
      const lang = editor?.document.languageId ?? 'none';
      outputChannel.show();
      outputChannel.appendLine(`[debug] extension active. language: ${lang}`);
      const all = await vscode.commands.getCommands(true);
      const relevant = all.filter(c => /call|hierarchy/i.test(c));
      outputChannel.appendLine(`[debug] call/hierarchy commands: ${JSON.stringify(relevant, null, 2)}`);
      vscode.window.showInformationMessage(`Call Tree active (${lang}). Check Output → Call Tree.`);
    })
  );

  // Register the showPanel command
  context.subscriptions.push(
    vscode.commands.registerCommand('callTree.showPanel', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showInformationMessage('No active editor.');
        return;
      }
      webviewProvider.showPanel(editor.document, editor.selection.active);
    })
  );

  // Pass the webview provider to the hover provider so it can auto-open
  hoverProvider.setWebviewProvider(webviewProvider);

  // Status bar item
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.text = '$(type-hierarchy) Call Tree';
  statusBarItem.tooltip = 'Show Call Tree Panel';
  statusBarItem.command = 'callTree.showPanel';
  context.subscriptions.push(statusBarItem);

  // Show/hide status bar based on active editor language
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(updateStatusBar)
  );
  updateStatusBar();
}

/**
 * Called when the extension is deactivated.
 */
export function deactivate(): void {
  // Subscriptions are disposed automatically via context.subscriptions
}

function updateStatusBar(): void {
  const editor = vscode.window.activeTextEditor;
  if (editor && SUPPORTED_LANGUAGES.includes(editor.document.languageId)) {
    statusBarItem.show();
  } else {
    statusBarItem.hide();
  }
}
