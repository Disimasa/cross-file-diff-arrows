'use strict';

const vscode = require('vscode');
const path = require('node:path');
const { crossedBoundary, adjacent } = require('./navigation');
const { contextFor, pullRequestEntries } = require('./pull-requests');

const native = {
  1: 'workbench.action.compareEditor.nextChange',
  '-1': 'workbench.action.compareEditor.previousChange'
};
const sameUri = (a, b) => !!a && !!b && a.toString() === b.toString();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const activeInput = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
let hintDecoration;
let pending;

function clearHint() {
  if (!pending) return;
  const { editor, timer } = pending;
  pending = undefined;
  clearTimeout(timer);
  editor.setDecorations(hintDecoration, []);
}

function sameBoundary(input, editor, selection, direction) {
  return pending?.editor === editor && pending.direction === direction
    && pending.column === vscode.window.tabGroups.activeTabGroup.viewColumn
    && sameInput(pending.input, input)
    && pending.line === selection.active.line
    && pending.character === (selection.active.character ?? 0);
}

function showBoundary(input, editor, selection, direction) {
  const { line, character = 0 } = selection.active;
  const decorationRange = editor.document.lineAt(line).range.end;
  const bg = new vscode.ThemeColor('editorHoverWidget.background');
  const fg = new vscode.ThemeColor('editorHoverWidget.foreground');
  const border = new vscode.ThemeColor('editorHoverWidget.border');
  const message = direction === 1 ? 'Click again for next file →' : '← Click again for previous file';
  pending = {
    editor, input, direction, line, character,
    column: vscode.window.tabGroups.activeTabGroup.viewColumn,
    timer: setTimeout(clearHint, 4000)
  };
  editor.setDecorations(hintDecoration, [{
    range: new vscode.Range(decorationRange, decorationRange),
    renderOptions: { after: { contentText: message, margin: '0 0 0 1.4em',
      color: fg, backgroundColor: bg, border: '1px solid', borderColor: border,
      textDecoration: 'none' } }
  }]);
}

function gitPath(uri) {
  if (uri.scheme !== 'git') return undefined;
  try {
    const data = JSON.parse(uri.query);
    return typeof data.path === 'string' ? data : undefined;
  } catch {
    return undefined;
  }
}

function sameInput(a, b) {
  return a instanceof vscode.TabInputTextDiff && b instanceof vscode.TabInputTextDiff
    && sameUri(a.original, b.original) && sameUri(a.modified, b.modified);
}

function entriesFor(api, repository) {
  const state = repository.state;
  const sort = (a, b) => a.uri.fsPath.localeCompare(b.uri.fsPath, undefined, { numeric: true });
  const result = [];
  for (const change of [...state.indexChanges].sort(sort)) {
    const file = change.renameUri || change.uri;
    // Git's API v1 Status enum: indexed modified, added, deleted, renamed, copied.
    if (![0, 1, 2, 3, 4].includes(change.status)) continue;
    const left = gitUri(api, change.originalUri || change.uri, 'HEAD');
    const right = change.status === 2 ? emptyUri(file) : gitUri(api, file, '');
    result.push({ file, left, right, staged: true });
  }
  for (const change of [...state.workingTreeChanges, ...(state.untrackedChanges || [])].sort(sort)) {
    const file = change.uri;
    // Git's API v1 Status enum: modified, deleted, untracked, intent-to-add.
    if (![5, 6, 7, 9].includes(change.status)) continue;
    const left = [7, 9].includes(change.status) ? emptyUri(file) : gitUri(api, file, '~');
    const right = change.status === 6 ? emptyUri(file) : file;
    result.push({ file, left, right, staged: false });
  }
  return result.filter((entry, i) => result.findIndex(e =>
    e.staged === entry.staged && sameUri(e.file, entry.file)) === i);
}

function gitUri(api, uri, ref) {
  return api.toGitUri(uri, ref);
}

function emptyUri(file) {
  return file.with({ scheme: 'single-file-diff-empty', query: '', fragment: '' });
}

function isTextDiff(input) {
  return input instanceof vscode.TabInputTextDiff;
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function matchEntry(input, entries) {
  const exact = entries.findIndex(e => sameUri(e.left, input.original) && sameUri(e.right, input.modified));
  if (exact !== -1) return exact;
  const right = gitPath(input.modified);
  const left = gitPath(input.original);
  // Only identify built-in local SCM diffs; don't hijack a commit or PR diff.
  const staged = right?.ref === '' && left?.ref === 'HEAD';
  const working = input.modified.scheme === 'file' && (left?.ref === '~' || left?.ref === '');
  if (!staged && !working) return -1;
  const file = right?.path || input.modified.fsPath;
  return entries.findIndex(e => e.staged === staged && samePath(e.file.fsPath, file));
}

function modifiedEditor(input) {
  const active = vscode.window.activeTextEditor;
  if (active && sameUri(active.document.uri, input.modified)) return active;
  const editors = vscode.window.visibleTextEditors.filter(e => sameUri(e.document.uri, input.modified));
  return editors.find(e => e.viewColumn === vscode.window.tabGroups.activeTabGroup.viewColumn)
    ?? (editors.length === 1 ? editors[0] : undefined);
}

async function nativeStep(input, editor, direction) {
  const before = editor.selection.active.line;
  await vscode.commands.executeCommand(native[direction]);
  // The workbench sends selection updates to the extension host asynchronously.
  // A one-hunk file may not emit any change because the cursor stays put.
  for (let i = 0; i < 10 && editor.selection.active.line === before; i++) {
    await pause(15);
    if (!sameInput(activeInput(), input)) return undefined;
  }
  return sameInput(activeInput(), input) ? editor.selection.active.line : undefined;
}

async function openAtEdge(entry, direction, current) {
  // Don't open binaries as text. Read via VS Code only; this writes no repository files.
  let left, right;
  try {
    [left, right] = await Promise.all([
      vscode.workspace.openTextDocument(entry.left),
      vscode.workspace.openTextDocument(entry.right)
    ]);
  } catch {
    return false;
  }
  if (!sameInput(activeInput(), current)) return undefined;
  if (left.getText() === right.getText()) return false;
  const line = direction === 1 ? right.lineCount - 1 : 0;
  const edge = new vscode.Range(line, 0, line, 0);
  const title = entry.title ?? (path.basename(entry.file.fsPath) + (entry.staged ? ' (Index)' : ' (Working Tree)'));
  await vscode.commands.executeCommand('vscode.diff', entry.left, entry.right, title, {
    viewColumn: vscode.window.tabGroups.activeTabGroup.viewColumn, preview: true, selection: edge
  });
  const input = activeInput();
  if (!isTextDiff(input) || !sameUri(input.modified, entry.right) || !sameUri(input.original, entry.left)) {
    return undefined;
  }
  // Diff computation may lag behind opening the native editor. Try again if
  // the cursor is still at the sentinel edge, unless that edge is the only line.
  for (let i = 0; i < 4; i++) {
    if (!sameInput(activeInput(), input)) return undefined;
    const editor = modifiedEditor(input);
    if (editor) {
      const after = await nativeStep(input, editor, direction);
      if (after === undefined) return undefined;
      if (after !== line || right.lineCount === 1) break;
    }
    await pause(50);
  }
  return true;
}

async function navigate(direction, origin) {
  const input = activeInput();
  if (!isTextDiff(input)) return;
  if (origin?.scheme && !sameUri(origin, input.original) && !sameUri(origin, input.modified)) return;
  const extension = vscode.extensions.getExtension('vscode.git');
  const api = extension && (await extension.activate()).getAPI(1);
  if (!api || !sameInput(activeInput(), input)) return;
  const info = gitPath(input.modified) || gitPath(input.original);
  const repo = api.getRepository(info ? vscode.Uri.file(info.path) : input.modified);
  const pr = contextFor(input);
  const entries = pr ? await pullRequestEntries(vscode, api, pr) : repo ? entriesFor(api, repo) : [];
  if (!sameInput(activeInput(), input)) return;
  const index = pr
    ? entries.findIndex(entry => pr.kind === 'pr' ? entry.fileName === pr.data.fileName
      : samePath(entry.file.fsPath, pr.file.fsPath))
    : matchEntry(input, entries);
  if (index < 0) {
    clearHint();
    if (pr) vscode.window.setStatusBarMessage('Git Diff: PR file list unavailable. Try checking out the PR and opening a modified file.', 3500);
    await vscode.commands.executeCommand(native[direction]);
    return;
  }
  const editor = modifiedEditor(input);
  if (!editor) return;
  const before = editor.selection;
  const confirmed = sameBoundary(input, editor, before, direction);
  clearHint();
  const candidates = adjacent(entries, index, direction);
  if (!confirmed) {
    const after = await nativeStep(input, editor, direction);
    if (after === undefined || !crossedBoundary(before.active.line, after, direction)) return;
    editor.selection = before;
    editor.revealRange(before);
    if (candidates.length) {
      showBoundary(input, editor, before, direction);
      return;
    }
  }
  for (const entry of candidates) {
    const outcome = await openAtEdge(entry, direction, input);
    if (outcome !== false) return;
  }
  if (sameInput(activeInput(), input)) {
    editor.selection = before;
    editor.revealRange(before);
    vscode.window.setStatusBarMessage(direction === 1 ? 'Git Diff: last change' : 'Git Diff: first change', 1800);
  }
}

function activate(context) {
  hintDecoration = vscode.window.createTextEditorDecorationType({});
  let busy = false;
  const run = direction => async origin => {
    if (busy) return;
    busy = true;
    try {
      await navigate(direction, origin);
    } catch (error) {
      vscode.window.showWarningMessage('Git Diff navigation: ' + (error?.message || String(error)));
    } finally {
      busy = false;
    }
  };
  context.subscriptions.push(
    hintDecoration,
    { dispose: clearHint },
    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (pending && editor !== pending.editor) clearHint();
    }),
    vscode.window.onDidChangeTextEditorSelection(event => {
      if (pending?.editor === event.textEditor
        && (event.kind === vscode.TextEditorSelectionChangeKind.Mouse
          || event.kind === vscode.TextEditorSelectionChangeKind.Keyboard)) clearHint();
    }),
    vscode.workspace.registerTextDocumentContentProvider('single-file-diff-empty', { provideTextDocumentContent: () => '' }),
    vscode.commands.registerCommand('singleFileDiffArrows.previous', run(-1)),
    vscode.commands.registerCommand('singleFileDiffArrows.next', run(1))
  );
}

module.exports = { activate };
