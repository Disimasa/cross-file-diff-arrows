import * as vscode from 'vscode';
import type { Direction } from './model';
import { sameUri } from './model';

interface ChangeEdges {
  readonly first: number;
  readonly last: number;
}

const MAX_DOCUMENT_LINES = 12_000;
const MAX_DOCUMENT_CHARS = 500_000;
const MAX_ALIGNMENT_CELLS = 250_000;

// Compare only the changed window. Ambiguous alignments and large files stay
// on the native fallback rather than guessing where VS Code will navigate.
function findEdges(left: readonly string[], right: readonly string[]): ChangeEdges | undefined {
  let first = 0;
  while (first < left.length && first < right.length && left[first] === right[first]) first++;
  if (first === left.length && first === right.length) return undefined;

  let a = left.length;
  let b = right.length;
  while (a > first && b > first && left[a - 1] === right[b - 1]) {
    a--;
    b--;
  }

  const width = b - first + 1;
  const height = a - first + 1;
  const line = (index: number) => Math.min(index, right.length - 1);
  if (width === 1 || height === 1) return { first: line(first), last: line(first) };
  if (width * height > MAX_ALIGNMENT_CELLS) return undefined;

  const table = new Uint16Array(width * height);
  const score = (i: number, j: number) => table[i * width + j] ?? 0;
  for (let i = height - 2; i >= 0; i--) {
    for (let j = width - 2; j >= 0; j--) {
      table[i * width + j] = left[first + i] === right[first + j]
        ? 1 + score(i + 1, j + 1)
        : Math.max(score(i + 1, j), score(i, j + 1));
    }
  }

  let i = 0;
  let j = 0;
  let last = first;
  let inChange = false;
  while (i < height - 1 || j < width - 1) {
    if (i < height - 1 && j < width - 1 && left[first + i] === right[first + j]) {
      // If the same line can be aligned elsewhere, the native editor's
      // heuristic decides. Don't force a target for this ambiguous diff.
      if (score(i + 1, j) === score(i, j) || score(i, j + 1) === score(i, j)) return undefined;
      i++;
      j++;
      inChange = false;
      continue;
    }
    if (!inChange) {
      last = first + j;
      inChange = true;
    }
    if (i === height - 1) j++;
    else if (j === width - 1) i++;
    else {
      const down = score(i + 1, j);
      const across = score(i, j + 1);
      if (down > 0 && down === across
        && left[first + i + 1] !== right[first + j + 1]) return undefined;
      if (down >= across) i++;
      else j++;
    }
  }
  return { first: line(first), last: line(last) };
}

interface CachedEdges {
  readonly original: vscode.TextDocument;
  readonly originalVersion: number;
  readonly modifiedVersion: number;
  readonly ignoreTrimWhitespace: boolean;
  readonly edges: ChangeEdges | undefined;
}

const cache = new WeakMap<vscode.TextDocument, CachedEdges>();

export function changeEdges(original: vscode.TextDocument, modified: vscode.TextDocument): ChangeEdges | undefined {
  const ignoreTrimWhitespace = vscode.workspace.getConfiguration('diffEditor', modified.uri)
    .get('ignoreTrimWhitespace', true);
  const cached = cache.get(modified);
  if (cached?.original === original && cached.originalVersion === original.version
    && cached.modifiedVersion === modified.version && cached.ignoreTrimWhitespace === ignoreTrimWhitespace) {
    return cached.edges;
  }

  const lines = (doc: vscode.TextDocument) => {
    if (doc.lineCount > MAX_DOCUMENT_LINES) return undefined;
    const content = doc.getText();
    if (content.length > MAX_DOCUMENT_CHARS) return undefined;
    const result = content.split(/\r\n|\n|\r/);
    return ignoreTrimWhitespace ? result.map(line => line.trim()) : result;
  };
  const left = lines(original);
  const right = lines(modified);
  const edges = left && right ? findEdges(left, right) : undefined;
  cache.set(modified, { original, originalVersion: original.version, modifiedVersion: modified.version, ignoreTrimWhitespace, edges });
  return edges;
}

export function visibleBoundary(input: vscode.TabInputTextDiff, editor: vscode.TextEditor, direction: Direction) {
  const original = vscode.workspace.textDocuments.find(doc => sameUri(doc.uri, input.original));
  const edges = original && changeEdges(original, editor.document);
  if (!edges) return undefined;
  const current = editor.selection.active.line;
  return direction === 1 ? current >= edges.last : current <= edges.first;
}
