import * as vscode from 'vscode';
import type { Direction } from './model';
import { sameUri } from './model';

export interface ChangeBlock {
  readonly start: number;
  readonly end: number;
}

const MAX_CHARS = 500_000;
const MAX_LINES = 12_000;
const MAX_MS = 60;

// This is the pure TypeScript line diff computer from the exact Microsoft
// package version used by VS Code 1.143. Pin it: the underscored export is not
// a stable API. The extension does not use the WASM or browser worker backend.
const engine = () => import('@vscode/diff').then(({ _DefaultLinesDiffComputer }) => new _DefaultLinesDiffComputer());
let computer: ReturnType<typeof engine> | undefined;
interface CacheEntry {
  readonly original: vscode.TextDocument;
  readonly versions: string;
  readonly blocks: Promise<readonly ChangeBlock[] | undefined>;
}
const cache = new WeakMap<vscode.TextDocument, CacheEntry>();

export function changeBlocks(original: vscode.TextDocument, modified: vscode.TextDocument) {
  const ignoreTrimWhitespace = vscode.workspace.getConfiguration('diffEditor', modified.uri)
    .get('ignoreTrimWhitespace', true);
  const versions = [original.version, modified.version, ignoreTrimWhitespace].join(':');
  const existing = cache.get(modified);
  if (existing?.original === original && existing.versions === versions) return existing.blocks;
  const blocks = computeBlocks(original, modified, ignoreTrimWhitespace);
  cache.set(modified, { original, versions, blocks });
  return blocks;
}

async function computeBlocks(
  left: vscode.TextDocument, right: vscode.TextDocument, ignoreTrimWhitespace: boolean,
): Promise<readonly ChangeBlock[] | undefined> {
  if (left.lineCount > MAX_LINES || right.lineCount > MAX_LINES) return undefined;
  const original = left.getText();
  const modified = right.getText();
  if (original.length > MAX_CHARS || modified.length > MAX_CHARS) return undefined;
  const algorithm = await (computer ??= engine());
  const { changes, hitTimeout } = algorithm.computeDiff(original.split(/\r\n|\n|\r/), modified.split(/\r\n|\n|\r/), {
    ignoreTrimWhitespace, maxComputationTimeMs: MAX_MS, computeMoves: false, extendToSubwords: false,
  });
  if (hitTimeout) return undefined;
  return changes.map(({ modified }) => ({
    start: Math.max(0, Math.min(right.lineCount - 1, modified.startLineNumber - 1)),
    end: Math.max(0, Math.min(right.lineCount - 1, modified.endLineNumberExclusive - 2)),
  })).map(block => ({ start: block.start, end: Math.max(block.start, block.end) }));
}

export async function activeChangeBlocks(input: vscode.TabInputTextDiff, editor: vscode.TextEditor) {
  const original = vscode.workspace.textDocuments.find(doc => sameUri(doc.uri, input.original));
  const loaded = original ?? await vscode.workspace.openTextDocument(input.original);
  return changeBlocks(loaded, editor.document);
}

export function changeInDirection(blocks: readonly ChangeBlock[], current: number, direction: Direction) {
  return direction === 1 ? blocks.find(block => block.start > current)
    : [...blocks].reverse().find(block => block.start < current);
}

export function selectBlock(editor: vscode.TextEditor, block: ChangeBlock): void {
  editor.selection = new vscode.Selection(block.start, 0, block.start, 0);
  editor.revealRange(new vscode.Range(block.start, 0, block.end, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}
