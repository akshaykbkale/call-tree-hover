import * as vscode from 'vscode';
import { buildCallTree, CallTreeNode } from './callTreeProvider';
import { CallTreeWebviewProvider } from './webviewProvider';

const HOVER_TIMEOUT_MS = 2000;

/**
 * Provides hover content showing the call tree for the symbol under the cursor.
 */
export class CallTreeHoverProvider implements vscode.HoverProvider {
  private webviewProvider: CallTreeWebviewProvider | undefined;
  private readonly log: vscode.OutputChannel;

  constructor(log: vscode.OutputChannel) {
    this.log = log;
  }

  /**
   * Inject the webview provider so hovers can auto-open the panel.
   */
  public setWebviewProvider(provider: CallTreeWebviewProvider): void {
    this.webviewProvider = provider;
  }

  /**
   * Called by VS Code when the user hovers over a symbol.
   */
  public async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<vscode.Hover | undefined> {
    const config = vscode.workspace.getConfiguration('callTree');
    if (!config.get<boolean>('showInHover', true)) {
      return undefined;
    }

    // Check that cursor is on a word (symbol)
    const wordRange = document.getWordRangeAtPosition(position);
    if (!wordRange) {
      return undefined;
    }

    const word = document.getText(wordRange);
    const maxDepth = config.get<number>('maxDepth', 3);
    this.log.appendLine(`[hover] triggered on "${word}" at ${position.line + 1}:${position.character + 1} in ${document.fileName}`);

    try {
      const tree = await withTimeout(
        buildCallTree(document, position, maxDepth, this.log),
        HOVER_TIMEOUT_MS
      );

      if (token.isCancellationRequested) {
        this.log.appendLine(`[hover] cancelled`);
        return undefined;
      }

      if (!tree) {
        this.log.appendLine(`[hover] no call hierarchy found for "${word}" — LS may not support it or cursor is not on a callable`);
        const md = new vscode.MarkdownString('**Call Tree**: No call hierarchy available for this symbol.\n\n*Try hovering over a function name. Check Output → Call Tree for details.*');
        return new vscode.Hover(md, wordRange);
      }

      this.log.appendLine(`[hover] tree built: ${tree.name}, ${tree.children.length} direct children`);

      const autoOpen = config.get<boolean>('autoOpenPanel', false);
      if (autoOpen && this.webviewProvider) {
        // Fire-and-forget; don't block hover
        this.webviewProvider.showPanel(document, position, tree);
      }

      const markdown = renderMarkdown(tree);
      return new vscode.Hover(markdown, wordRange);
    } catch {
      return undefined;
    }
  }
}

/**
 * Renders the call tree as a trusted MarkdownString with clickable links.
 * Links use command:vscode.open so clicking a node jumps to that function.
 */
function renderMarkdown(tree: CallTreeNode): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.isTrusted = true;
  md.supportHtml = false;

  md.appendMarkdown('**Call Tree**\n\n');

  const lines: string[] = [];
  renderNode(tree, '', true, lines);

  // Two trailing spaces = markdown line break (preserves newlines without a <p> gap)
  md.appendMarkdown(lines.join('  \n'));
  return md;
}

/** Non-breaking space — markdown collapses regular spaces, so we use this for indentation. */
const NB = '\u00a0';

/**
 * Builds a command URI that opens the given file at the given (1-indexed) line.
 */
function openCommandUri(uri: vscode.Uri, line: number): string {
  const args = encodeURIComponent(JSON.stringify([
    uri.toString(),
    { selection: { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } } },
  ]));
  return `command:vscode.open?${args}`;
}

/**
 * Recursively appends one markdown line per node, with clickable function-name links.
 */
function renderNode(
  node: CallTreeNode,
  prefix: string,
  isLast: boolean,
  lines: string[]
): void {
  // Replace spaces in prefix with non-breaking spaces so markdown doesn't collapse them
  const indent = prefix.split('').map(c => c === ' ' ? NB : c).join('');
  const connector = node.depth === 0 ? '' : (isLast ? `└──${NB}` : `├──${NB}`);

  const href = openCommandUri(node.uri, node.line);
  const link = `[${node.name}](${href})`;
  const fileInfo = `\`${node.file}:${node.line}\``;

  lines.push(`${indent}${connector}${link}${NB}${fileInfo}`);

  if (node.children.length === 0 && node.depth === 0) {
    lines.push(`${NB}${NB}*(no outgoing calls found)*`);
    return;
  }

  const childPrefix = node.depth === 0
    ? '    '
    : prefix + (isLast ? '    ' : `│${NB}${NB}${NB}`);

  for (let i = 0; i < node.children.length; i++) {
    renderNode(node.children[i], childPrefix, i === node.children.length - 1, lines);
  }
}

/**
 * Resolves a promise within the given timeout. Rejects if timed out.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
}
