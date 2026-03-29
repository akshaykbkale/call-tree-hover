import * as vscode from 'vscode';
import * as path from 'path';

/**
 * A node in the resolved call tree.
 */
export interface CallTreeNode {
  name: string;
  file: string;       // relative file path
  line: number;       // 1-indexed
  uri: vscode.Uri;
  range: vscode.Range;
  children: CallTreeNode[];
  depth: number;
}

// JS/TS keywords that look like calls but aren't function calls we care about
const SKIP_NAMES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'typeof', 'instanceof',
  'void', 'delete', 'new', 'return', 'throw', 'await', 'yield',
  'async', 'function', 'class', 'import', 'require', 'super',
  'Array', 'Object', 'Promise', 'String', 'Number', 'Boolean',
  'Map', 'Set', 'Error', 'console', 'JSON', 'Math',
]);

/**
 * Builds a call tree starting from the symbol at the given position.
 * Returns undefined if call hierarchy is not supported for the symbol.
 */
export async function buildCallTree(
  document: vscode.TextDocument,
  position: vscode.Position,
  maxDepth: number,
  log?: vscode.OutputChannel
): Promise<CallTreeNode | undefined> {
  try {
    log?.appendLine(`[tree] prepareCallHierarchy at ${position.line + 1}:${position.character + 1}`);
    const items = await vscode.commands.executeCommand<vscode.CallHierarchyItem[]>(
      'vscode.prepareCallHierarchy',
      document.uri,
      position
    );

    log?.appendLine(`[tree] prepareCallHierarchy returned: ${items ? items.length : 'undefined'} item(s)`);

    if (!items || items.length === 0) {
      return undefined;
    }

    const rootItem = items[0];
    log?.appendLine(`[tree] root item: ${rootItem.name}`);
    const visited = new Set<string>();

    return await buildNode(rootItem, 0, maxDepth, visited, document.uri, log);
  } catch (err) {
    log?.appendLine(`[tree] error in buildCallTree: ${err}`);
    return undefined;
  }
}

/**
 * Recursively builds a CallTreeNode for the given CallHierarchyItem.
 * Fetches outgoing calls by scanning the function body for call expressions,
 * then calling prepareCallHierarchy on each site.
 */
async function buildNode(
  item: vscode.CallHierarchyItem,
  depth: number,
  maxDepth: number,
  visited: Set<string>,
  rootUri: vscode.Uri,
  log?: vscode.OutputChannel
): Promise<CallTreeNode> {
  const key = nodeKey(item);
  const file = relativePath(item.uri, rootUri);

  const node: CallTreeNode = {
    name: item.name,
    file,
    line: item.range.start.line + 1,
    uri: item.uri,
    range: item.range,
    children: [],
    depth,
  };

  if (depth >= maxDepth || visited.has(key)) {
    return node;
  }

  visited.add(key);

  try {
    const childItems = await getOutgoingCallItems(item, log);
    log?.appendLine(`[tree] "${item.name}" depth=${depth} → ${childItems.length} outgoing call(s)`);

    if (childItems.length > 0) {
      const childPromises = childItems.map(child =>
        buildNode(child, depth + 1, maxDepth, new Set(visited), rootUri, log)
      );
      node.children = await Promise.all(childPromises);
    }
  } catch (err) {
    log?.appendLine(`[tree] error fetching children of "${item.name}": ${err}`);
  }

  return node;
}

/**
 * Finds outgoing call targets for a CallHierarchyItem by:
 * 1. Opening the item's document
 * 2. Scanning the function body for identifiers followed by '('
 * 3. Calling prepareCallHierarchy on each candidate position
 */
async function getOutgoingCallItems(
  item: vscode.CallHierarchyItem,
  log?: vscode.OutputChannel
): Promise<vscode.CallHierarchyItem[]> {
  const doc = await vscode.workspace.openTextDocument(item.uri);
  const bodyText = doc.getText(item.range);
  const bodyStart = doc.offsetAt(item.range.start);

  // Match identifiers immediately followed by '(' — these are call expressions
  const callRegex = /\b([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  const seen = new Set<string>();
  const results: vscode.CallHierarchyItem[] = [];

  let match: RegExpExecArray | null;
  while ((match = callRegex.exec(bodyText)) !== null) {
    const name = match[1];
    if (SKIP_NAMES.has(name)) {
      continue;
    }

    const charOffset = bodyStart + match.index;
    const pos = doc.positionAt(charOffset);

    // Skip the function's own name (selectionRange covers it)
    if (item.selectionRange.contains(pos)) {
      continue;
    }

    try {
      const children = await vscode.commands.executeCommand<vscode.CallHierarchyItem[]>(
        'vscode.prepareCallHierarchy',
        item.uri,
        pos
      );
      if (children && children.length > 0) {
        const child = children[0];
        const childKey = nodeKey(child);
        if (!seen.has(childKey)) {
          seen.add(childKey);
          results.push(child);
        }
      }
    } catch {
      // Ignore positions where call hierarchy isn't available
    }
  }

  log?.appendLine(`[tree] getOutgoingCallItems("${item.name}"): found ${results.length} unique targets`);
  return results;
}

/**
 * Returns a unique key for a CallHierarchyItem to detect cycles.
 */
function nodeKey(item: vscode.CallHierarchyItem): string {
  const { start } = item.range;
  return `${item.uri.toString()}:${start.line}:${start.character}`;
}

/**
 * Returns a relative path from the workspace root, falling back to basename.
 */
function relativePath(uri: vscode.Uri, rootUri: vscode.Uri): string {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (workspaceFolders && workspaceFolders.length > 0) {
    const workspaceRoot = workspaceFolders[0].uri.fsPath;
    const rel = path.relative(workspaceRoot, uri.fsPath);
    if (!rel.startsWith('..')) {
      return rel;
    }
  }
  try {
    const rel = path.relative(path.dirname(rootUri.fsPath), uri.fsPath);
    if (!rel.startsWith('..')) {
      return rel;
    }
  } catch {
    // ignore
  }
  return path.basename(uri.fsPath);
}
