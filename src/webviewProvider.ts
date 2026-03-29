import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { buildCallTree, CallTreeNode } from './callTreeProvider';

/**
 * Manages the Call Tree side panel webview.
 */
export class CallTreeWebviewProvider {
  private panel: vscode.WebviewPanel | undefined;
  private readonly extensionUri: vscode.Uri;

  constructor(extensionUri: vscode.Uri) {
    this.extensionUri = extensionUri;
  }

  /**
   * Opens (or reveals) the panel and renders the call tree for the given position.
   * Optionally accepts a pre-built tree to avoid re-fetching.
   */
  public async showPanel(
    document: vscode.TextDocument,
    position: vscode.Position,
    prebuiltTree?: CallTreeNode
  ): Promise<void> {
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        'callTreePanel',
        'Call Tree',
        vscode.ViewColumn.Beside,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
        }
      );

      this.panel.onDidDispose(() => {
        this.panel = undefined;
      });

      this.panel.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
        if (message.command === 'navigate') {
          await this.navigateTo(message.uri, message.line);
        }
      });
    } else {
      this.panel.reveal(vscode.ViewColumn.Beside, true);
    }

    this.panel.webview.html = this.getLoadingHtml();

    try {
      const config = vscode.workspace.getConfiguration('callTree');
      const maxDepth = config.get<number>('maxDepth', 3);

      const tree = prebuiltTree ?? await buildCallTree(document, position, maxDepth);

      if (!tree) {
        this.panel.webview.html = this.getErrorHtml('No call hierarchy found for this symbol.');
        return;
      }

      this.panel.title = `Call Tree — ${tree.name}`;
      const treeNonce = generateNonce();
      // Set HTML shell first (no tree data inline), then push data via postMessage
      this.panel.webview.html = this.getWebviewHtml(treeNonce);
      // VS Code buffers postMessage until the webview is ready
      await this.panel.webview.postMessage({
        command: 'setTree',
        tree: this.serializeTree(tree),
      });
    } catch {
      this.panel.webview.html = this.getErrorHtml('Failed to build call tree.');
    }
  }

  /**
   * Opens the file at the given URI and jumps to the specified line.
   */
  private async navigateTo(uriString: string, line: number): Promise<void> {
    try {
      const uri = vscode.Uri.parse(uriString);
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      const targetLine = Math.max(0, line - 1);
      const range = new vscode.Range(targetLine, 0, targetLine, 0);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      editor.selection = new vscode.Selection(range.start, range.start);
    } catch {
      vscode.window.showErrorMessage('Could not navigate to the selected function.');
    }
  }

  /**
   * Serializes the call tree to a plain object for postMessage transfer.
   */
  private serializeTree(node: CallTreeNode): SerializedNode {
    return {
      name: node.name,
      file: node.file,
      line: node.line,
      uri: node.uri.toString(),
      children: node.children.map(c => this.serializeTree(c)),
    };
  }

  private getLoadingHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <title>Call Tree</title>
  <style>body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}</style>
</head>
<body><p>Loading call tree…</p></body>
</html>`;
  }

  private getErrorHtml(message: string): string {
    const escaped = message
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <title>Call Tree</title>
  <style>body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}</style>
</head>
<body><p>${escaped}</p></body>
</html>`;
  }

  private getWebviewHtml(nonce: string): string {
    // D3 v7.9.0 pinned with SRI hash — prevents supply-chain tampering via CDN
    const d3Src = 'https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js';
    const d3Integrity = 'sha256-wlBa8/z/Tm0hS8lDIi3RFDShudBfh8+LNKECqCe8fWs=';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' https://cdn.jsdelivr.net; style-src 'unsafe-inline';">
  <title>Call Tree</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 8px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      overflow: auto;
    }
    svg { width: 100%; overflow: visible; }
    .node rect {
      fill: var(--vscode-editor-background);
      stroke: var(--vscode-focusBorder);
      stroke-width: 1.5px;
      cursor: pointer;
    }
    .node rect:hover { fill: var(--vscode-list-hoverBackground); }
    .node .label-name {
      font-weight: bold;
      fill: var(--vscode-editor-foreground);
      font-size: 12px;
      pointer-events: none;
    }
    .node .label-file {
      fill: var(--vscode-descriptionForeground);
      font-size: 10px;
      pointer-events: none;
    }
    .link {
      fill: none;
      stroke: var(--vscode-focusBorder);
      stroke-width: 1.5px;
      opacity: 0.6;
    }
    #fallback {
      display: none;
      white-space: pre;
      font-family: monospace;
      font-size: 13px;
    }
    #loading { padding: 16px; }
  </style>
</head>
<body>
  <p id="loading">Rendering…</p>
  <svg id="tree-svg" style="display:none"></svg>
  <pre id="fallback"></pre>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let treeData = null;

    function buildTextTree(node, prefix, isLast) {
      const conn = isLast ? '└── ' : '├── ';
      let out = (prefix ? prefix + conn : '') + node.name + '  (' + node.file + ':' + node.line + ')\\n';
      const childPrefix = prefix ? prefix + (isLast ? '    ' : '│   ') : '';
      for (let i = 0; i < node.children.length; i++) {
        out += buildTextTree(node.children[i], childPrefix, i === node.children.length - 1);
      }
      return out;
    }

    function showFallback() {
      document.getElementById('loading').style.display = 'none';
      document.getElementById('tree-svg').style.display = 'none';
      const fb = document.getElementById('fallback');
      fb.style.display = 'block';
      fb.textContent = treeData ? buildTextTree(treeData, '', true) : 'No data.';
    }

    function loadD3() {
      const script = document.createElement('script');
      script.src = '${d3Src}';
      script.integrity = '${d3Integrity}';
      script.crossOrigin = 'anonymous';
      script.onload = renderTree;
      script.onerror = showFallback;
      document.head.appendChild(script);
    }

    function renderTree() {
      if (!treeData) { return; }
      document.getElementById('loading').style.display = 'none';
      document.getElementById('tree-svg').style.display = '';

      const NODE_WIDTH = 200, NODE_HEIGHT = 44, H_GAP = 40, V_GAP = 60;
      const root = d3.hierarchy(treeData, d => d.children);
      const treeLayout = d3.tree().nodeSize([NODE_WIDTH + H_GAP, NODE_HEIGHT + V_GAP]);
      treeLayout(root);

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      root.each(d => {
        minX = Math.min(minX, d.x - NODE_WIDTH / 2);
        maxX = Math.max(maxX, d.x + NODE_WIDTH / 2);
        minY = Math.min(minY, d.y);
        maxY = Math.max(maxY, d.y + NODE_HEIGHT);
      });

      const padding = 20;
      const svg = d3.select('#tree-svg')
        .attr('viewBox', [minX - padding, minY - padding, maxX - minX + padding * 2, maxY - minY + padding * 2].join(' '))
        .style('height', (maxY - minY + padding * 2) + 'px');

      svg.selectAll('.link')
        .data(root.links())
        .join('path')
        .attr('class', 'link')
        .attr('d', d => d3.linkVertical()({
          source: { x: d.source.x, y: d.source.y + NODE_HEIGHT },
          target: { x: d.target.x, y: d.target.y },
        }));

      const nodes = svg.selectAll('.node')
        .data(root.descendants())
        .join('g')
        .attr('class', 'node')
        .attr('transform', d => 'translate(' + (d.x - NODE_WIDTH / 2) + ',' + d.y + ')')
        .on('click', (event, d) => {
          vscode.postMessage({ command: 'navigate', uri: d.data.uri, line: d.data.line });
        });

      nodes.append('rect').attr('width', NODE_WIDTH).attr('height', NODE_HEIGHT).attr('rx', 6).attr('ry', 6);
      nodes.append('text').attr('class', 'label-name').attr('x', NODE_WIDTH / 2).attr('y', 16).attr('text-anchor', 'middle').text(d => d.data.name);
      nodes.append('text').attr('class', 'label-file').attr('x', NODE_WIDTH / 2).attr('y', 32).attr('text-anchor', 'middle').text(d => d.data.file + ':' + d.data.line);
    }

    // Receive tree data from the extension via postMessage (never via inline script)
    window.addEventListener('message', event => {
      const msg = event.data;
      if (msg.command === 'setTree') {
        treeData = msg.tree;
        loadD3();
      }
    });
  </script>
</body>
</html>`;
  }
}

/** Generates a cryptographically random nonce for CSP. */
function generateNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

interface SerializedNode {
  name: string;
  file: string;
  line: number;
  uri: string;
  children: SerializedNode[];
}

interface WebviewMessage {
  command: 'navigate';
  uri: string;
  line: number;
}
