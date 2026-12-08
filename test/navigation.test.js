'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class Uri {
  constructor(scheme, fsPath, query = '') { Object.assign(this, { scheme, fsPath, path: fsPath, query }); }
  static file(file) { return new Uri('file', file); }
  static joinPath(root, ...parts) { return new Uri(root.scheme, root.fsPath + '/' + parts.join('/')); }
  toString() { return this.scheme + ':' + this.fsPath + '?' + this.query; }
  with({ scheme = this.scheme, query = this.query }) { return new Uri(scheme, this.fsPath, query); }
}
class TabInputTextDiff {
  constructor(original, modified) { Object.assign(this, { original, modified }); }
}
class Range {
  constructor(line) { this.active = { line }; }
}

function fixture() {
  const commands = new Map();
  const hints = [];
  const diffs = new Map();
  const group = { viewColumn: 1, activeTab: null };
  const working = name => Uri.file('/workspace/' + name);
  const api = {
    toGitUri: (uri, ref) => new Uri('git', uri.fsPath, JSON.stringify({ path: uri.fsPath, ref })),
    getRepository: () => repo
  };
  const textEditors = [];
  const file = (name, status = 5) => ({ uri: working(name), status });
  const a = file('a.txt'), b = file('b.txt'), c = file('c.txt');
  const repo = { rootUri: Uri.file('/workspace'), state: { indexChanges: [], workingTreeChanges: [a, b, c], untrackedChanges: [] } };
  const prExt = { isActive: false };
  const settings = { selectedLines: { '/workspace/a.txt': [2, 8], '/workspace/b.txt': [4], '/workspace/c.txt': [5, 9] } };
  const doc = uri => ({
    uri, lineCount: 20, lineAt: line => ({ range: { end: { line, character: 20 } } }),
    getText: () => uri.toString()
  });
  const window = {
    tabGroups: { activeTabGroup: group },
    get activeTextEditor() { return textEditors[0]; },
    visibleTextEditors: textEditors,
    createTextEditorDecorationType: () => ({}),
    onDidChangeActiveTextEditor: () => ({}),
    onDidChangeTextEditorSelection: () => ({}),
    showWarningMessage: msg => { throw new Error(msg); },
    setStatusBarMessage() {}
  };
  function open(original, modified, line) {
    group.activeTab = { input: new TabInputTextDiff(original, modified) };
    textEditors[0] = { document: doc(modified), selection: new Range(line), viewColumn: 1, revealRange() {}, setDecorations: (_, list) => hints.push(list) };
  }
  const vscode = {
    Uri, Range, TabInputTextDiff, window, ThemeColor: class ThemeColor {},
    extensions: { getExtension: id => id === 'vscode.git' ? ({ activate: async () => ({ getAPI: () => api }) }) : prExt },
    workspace: {
      registerTextDocumentContentProvider: () => ({}),
      openTextDocument: async uri => {
        if (uri.fsPath === settings.binary) throw Error('binary');
        return doc(uri);
      }
    },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return {}; },
      executeCommand: async (id, ...args) => {
        if (id === 'vscode.diff') {
          const [original, modified, , opts] = args;
          open(original, modified, opts.selection.active.line);
          diffs.set(modified.fsPath, [original, modified]);
          return;
        }
        const ed = window.activeTextEditor;
        const line = ed.selection.active.line;
        const hunks = settings.selectedLines[ed.document.uri.fsPath];
        const target = id.endsWith('.nextChange') ? hunks.find(h => h > line) ?? hunks[0]
          : hunks.findLast(h => h < line) ?? hunks.at(-1);
        setTimeout(() => { ed.selection = new Range(target); }, 3);
      }
    }
  };
  const old = Module._load;
  try {
    delete require.cache[require.resolve('../extension')];
    Module._load = function (id, ...args) { return id === 'vscode' ? vscode : old.call(this, id, ...args); };
    require('../extension').activate({ subscriptions: [] });
  } finally { Module._load = old; }
  return {
    repo, settings, diffs, api, prExt, open, hints, current: () => group.activeTab.input,
    show(name, line, leftRef = '~', rightRef) {
      const uri = working(name);
      open(api.toGitUri(uri, leftRef), rightRef === undefined ? uri : api.toGitUri(uri, rightRef), line);
    },
    at: () => [window.activeTextEditor.document.uri.fsPath, window.activeTextEditor.selection.active.line],
    next: () => commands.get('singleFileDiffArrows.next')(window.activeTextEditor.document.uri),
    prev: () => commands.get('singleFileDiffArrows.previous')(window.activeTextEditor.document.uri)
  };
}

test('toolbar advances within a file then opens the first change of the next native diff', async () => {
  const f = fixture();
  f.show('a.txt', 2);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
  assert.match(f.hints.at(-1)[0].renderOptions.after.contentText, /next file/);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.equal(f.diffs.get('/workspace/b.txt')[1].scheme, 'file');
});

test('one-hunk file switches backward to the last change of the previous file', async () => {
  const f = fixture();
  f.show('b.txt', 4);
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.match(f.hints.at(-1)[0].renderOptions.after.contentText, /previous file/);
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
});

test('stops at the end of the last file without wrapping', async () => {
  const f = fixture();
  f.show('c.txt', 9);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 9]);
});

test('skips binary files and opens the next text diff', async () => {
  const f = fixture();
  f.settings.binary = '/workspace/b.txt';
  f.show('a.txt', 8);
  await f.next();
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 5]);
});

test('keeps native behavior in a comparison that is not a local SCM diff', async () => {
  const f = fixture();
  f.show('a.txt', 8, 'abcd123');
  await f.next();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(f.at(), ['/workspace/a.txt', 2]);
  assert.equal(f.diffs.size, 0);
});

test('staged changes use the index rather than the working copy', async () => {
  const f = fixture();
  f.repo.state.indexChanges = [{ uri: Uri.file('/workspace/b.txt'), status: 0 }];
  f.show('a.txt', 2);
  await f.prev();
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.equal(JSON.parse(f.diffs.get('/workspace/b.txt')[1].query).ref, '');
});

const base = '1'.repeat(40);
const head = '2'.repeat(40);
function prUri(fileName, isBase, prNumber = 12) {
  return new Uri('pr', '/workspace/' + fileName, JSON.stringify({
    baseCommit: base, headCommit: head, isBase, fileName, prNumber, status: 3, remoteName: 'origin'
  }));
}
function reviewUri(fileName, isBase) {
  return new Uri('review', '/workspace/' + fileName, JSON.stringify({
    path: fileName, commit: isBase ? base : '', base: isBase, isOutdated: false, rootPath: '/workspace'
  }));
}
test('GitHub PR diff follows committed PR files, not unrelated working tree changes', async () => {
  const f = fixture();
  f.repo.diffBetween = async (left, right) => {
    assert.equal(left, base);
    assert.equal(right, head);
    return ['a.txt', 'c.txt'].map(name => ({ uri: Uri.file('/workspace/' + name), status: 0 }));
  };
  f.open(prUri('a.txt', true), prUri('a.txt', false), 8);
  await f.next();
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 5]);
  assert.equal(f.current().modified.scheme, 'pr');
  assert.equal(JSON.parse(f.current().modified.query).prNumber, 12);
});
test('checked-out GitHub PR uses review URIs and preserves the working file editor', async () => {
  const f = fixture();
  f.repo.state.HEAD = { commit: head };
  f.repo.diffBetween = async () => ['a.txt', 'c.txt'].map(name => ({ uri: Uri.file('/workspace/' + name), status: 0 }));
  f.open(reviewUri('a.txt', true), Uri.file('/workspace/a.txt'), 8);
  await f.next();
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 5]);
  assert.equal(f.current().original.scheme, 'review');
  assert.equal(f.current().modified.scheme, 'file');
});
test('unfetched PR uses official extension file list without asking for credentials', async () => {
  const f = fixture();
  let called = false;
  f.repo.diffBetween = async () => { throw Error('missing object'); };
  f.prExt.isActive = true;
  f.prExt.exports = { repositoriesManager: { folderManagers: [{
    repository: f.repo,
    gitHubRepositories: [{
      remote: { remoteName: 'origin' },
      async getPullRequest(number) {
        called = true;
        assert.equal(number, 13);
        return {
          head: { sha: head },
          fileChanges: new Map(['a.txt', 'b.txt'].map(fileName => [
            fileName, { fileName, status: 3, baseCommit: base }
          ]))
        };
      }
    }]
  }] } };
  f.open(prUri('a.txt', true, 13), prUri('a.txt', false, 13), 8);
  await f.next();
  await f.next();
  assert.ok(called);
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.equal(f.current().modified.scheme, 'pr');
});

test('changing direction after a hint does not confirm the stale next-file action', async () => {
  const f = fixture();
  f.show('a.txt', 8);
  await f.next();
  assert.equal(f.hints.at(-1).length, 1);
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 2]);
  assert.equal(f.hints.at(-1).length, 0);
  assert.equal(f.diffs.size, 0);
});
