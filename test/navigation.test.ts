import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { join, resolve, sep } from 'node:path';

class Uri {
  readonly path: string;

  constructor(readonly scheme: string, readonly fsPath: string, readonly query = '') {
    this.path = fsPath;
  }
  static file(file: string) { return new Uri('file', file); }
  static joinPath(root: Uri, ...parts: string[]) { return Uri.file(root.fsPath + '/' + parts.join('/')); }
  toString() { return this.scheme + ':' + this.fsPath + '?' + this.query; }
  with({ scheme = this.scheme, query = this.query }: { scheme?: string; query?: string }) {
    return new Uri(scheme, this.fsPath, query);
  }
}

class TabInputTextDiff {
  constructor(readonly original: Uri, readonly modified: Uri) {}
}

interface Position { line: number; character?: number }
class Range {
  readonly active: Position;
  constructor(start: number | Position) {
    this.active = typeof start === 'number' ? { line: start, character: 0 } : start;
  }
}

interface Change { uri: Uri; status: number }
interface Repository {
  rootUri: Uri;
  state: { indexChanges: Change[]; workingTreeChanges: Change[]; untrackedChanges: Change[]; HEAD?: { commit: string } };
  diffBetween?(left: string, right: string): Promise<Change[]>;
}
interface Hint { renderOptions: { after: { contentText: string } } }
interface Editor {
  document: ReturnType<typeof documentFor>;
  selection: Range;
  viewColumn: number;
  setDecorations(decoration: unknown, hints: Hint[]): void;
  revealRange(): void;
}
const file = (name: string) => Uri.file('/workspace/' + name);
const documentFor = (uri: Uri) => ({
  uri,
  lineCount: 20,
  lineAt: (line: number) => ({ range: { end: { line, character: 20 } } }),
  getText: () => uri.toString(),
});

type Command = (origin: Uri) => Promise<void>;
type ActiveEditorListener = (editor: Editor | undefined) => void;

function fixture(t: { after(fn: () => void): void }) {
  const commands = new Map<string, Command>();
  const hints: Hint[][] = [];
  const diffs = new Map<string, [Uri, Uri]>();
  const group: { viewColumn: number; activeTab?: { input: TabInputTextDiff } } = { viewColumn: 1 };
  const editorListeners: ActiveEditorListener[] = [];
  const repo: Repository = {
    rootUri: Uri.file('/workspace'),
    state: {
      indexChanges: [],
      workingTreeChanges: ['a.txt', 'b.txt', 'c.txt'].map(name => ({ uri: file(name), status: 5 })),
      untrackedChanges: [],
    },
  };
  const api = {
    toGitUri: (uri: Uri, ref: string) => new Uri('git', uri.fsPath, JSON.stringify({ path: uri.fsPath, ref })),
    getRepository: () => repo,
  };
  const prExt: { isActive: boolean; exports?: unknown } = { isActive: false };
  const settings: { selectedLines: Record<string, number[]>; binary?: string } = {
    selectedLines: { '/workspace/a.txt': [2, 8], '/workspace/b.txt': [4], '/workspace/c.txt': [5, 9] },
  };
  const textEditors: Editor[] = [];

  function activeEditor(): Editor {
    const editor = textEditors[0];
    assert.ok(editor, 'expected a diff to be open');
    return editor;
  }

  function open(original: Uri, modified: Uri, line: number) {
    group.activeTab = { input: new TabInputTextDiff(original, modified) };
    textEditors[0] = {
      document: documentFor(modified),
      selection: new Range(line),
      viewColumn: 1,
      revealRange() {},
      setDecorations: (_, list) => { hints.push(list); },
    };
    for (const listener of editorListeners) listener(activeEditor());
  }

  const disposable = () => ({ dispose() {} });
  const vscode = {
    Uri, Range, TabInputTextDiff,
    ThemeColor: class ThemeColor {},
    window: {
      tabGroups: { activeTabGroup: group },
      get activeTextEditor() { return activeEditor(); },
      visibleTextEditors: textEditors,
      createTextEditorDecorationType: disposable,
      onDidChangeActiveTextEditor: (listener: ActiveEditorListener) => {
        editorListeners.push(listener);
        return disposable();
      },
      onDidChangeTextEditorSelection: disposable,
      showWarningMessage: (message: string) => { throw new Error(message); },
      setStatusBarMessage() {},
    },
    extensions: {
      getExtension: (id: string) => id === 'vscode.git'
        ? { activate: async () => ({ getAPI: () => api }) }
        : prExt,
    },
    workspace: {
      registerTextDocumentContentProvider: disposable,
      openTextDocument: async (uri: Uri) => {
        if (uri.fsPath === settings.binary) throw Error('binary');
        return documentFor(uri);
      },
    },
    commands: {
      registerCommand: (id: string, fn: Command) => { commands.set(id, fn); return disposable(); },
      executeCommand: async (id: string, original?: Uri, modified?: Uri, _title?: string, options?: { selection: Range }) => {
        if (id === 'vscode.diff') {
          assert.ok(original && modified && options);
          open(original, modified, options.selection.active.line);
          diffs.set(modified.fsPath, [original, modified]);
          return;
        }
        const ed = activeEditor();
        const line = ed.selection.active.line;
        const hunks = settings.selectedLines[ed.document.uri.fsPath];
        assert.ok(hunks && hunks.length);
        const target = id.endsWith('.nextChange') ? hunks.find(hunk => hunk > line) ?? hunks[0]
          : [...hunks].reverse().find(hunk => hunk < line) ?? hunks.at(-1);
        assert.notEqual(target, undefined);
        if (target !== undefined) setTimeout(() => { ed.selection = new Range(target); }, 3);
      },
    },
  };

  // Load the *packaged* entry point against a fresh VS Code stub per test.
  type Loader = (this: unknown, id: string, ...args: unknown[]) => unknown;
  const loader = Module as typeof Module & { _load: Loader };
  const originalLoad = loader._load;
  const buildRoot = resolve('dist');
  const subscriptions: Array<{ dispose(): void }> = [];
  try {
    for (const path of Object.keys(require.cache)) {
      if (path.startsWith(buildRoot + sep)) delete require.cache[path];
    }
    loader._load = function (id, ...args) {
      return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
    };
    (require(join(buildRoot, 'extension.js')) as { activate(context: { subscriptions: typeof subscriptions }): void })
      .activate({ subscriptions });
  } finally {
    loader._load = originalLoad;
  }
  t.after(() => { for (const subscription of subscriptions) subscription.dispose(); });

  function invoke(command: string) {
    const run = commands.get('singleFileDiffArrows.' + command);
    assert.ok(run);
    return run(activeEditor().document.uri);
  }

  return {
    repo, settings, diffs, prExt, open,
    current() { assert.ok(group.activeTab); return group.activeTab.input; },
    show(name: string, line: number, leftRef = '~', rightRef?: string) {
      const uri = file(name);
      open(api.toGitUri(uri, leftRef), rightRef === undefined ? uri : api.toGitUri(uri, rightRef), line);
    },
    at: () => [activeEditor().document.uri.fsPath, activeEditor().selection.active.line],
    lastHint: () => hints.at(-1)?.[0]?.renderOptions.after.contentText ?? '',
    next: () => invoke('next'),
    prev: () => invoke('previous'),
  };
}

test('advances within a diff and only opens the next file after a second click', async t => {
  const f = fixture(t);
  f.show('a.txt', 2);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
  assert.match(f.lastHint(), /next file/);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.equal(f.current().modified.scheme, 'file');
});

test('one-hunk file switches backward to the previous file’s last change', async t => {
  const f = fixture(t);
  f.show('b.txt', 4);
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.match(f.lastHint(), /previous file/);
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
});

test('does not wrap past the last file', async t => {
  const f = fixture(t);
  f.show('c.txt', 9);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 9]);
});

test('skips binary files', async t => {
  const f = fixture(t);
  f.settings.binary = '/workspace/b.txt';
  f.show('a.txt', 8);
  await f.next();
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 5]);
});

test('keeps native behavior in comparisons that are not local SCM or PR diffs', async t => {
  const f = fixture(t);
  f.show('a.txt', 8, 'abcd123');
  await f.next();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(f.at(), ['/workspace/a.txt', 2]);
  assert.equal(f.diffs.size, 0);
});

test('staged changes use the index rather than the working copy', async t => {
  const f = fixture(t);
  f.repo.state.indexChanges = [{ uri: file('b.txt'), status: 0 }];
  f.show('a.txt', 2);
  await f.prev();
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.equal(JSON.parse(f.current().modified.query).ref, '');
});

const base = '1'.repeat(40);
const head = '2'.repeat(40);

function prUri(fileName: string, isBase: boolean, prNumber = 12) {
  return new Uri('pr', file(fileName).fsPath, JSON.stringify({
    baseCommit: base, headCommit: head, isBase, fileName, prNumber, status: 3, remoteName: 'origin',
  }));
}
function reviewUri(fileName: string, isBase: boolean) {
  return new Uri('review', file(fileName).fsPath, JSON.stringify({
    path: fileName, commit: isBase ? base : '', base: isBase, isOutdated: false, rootPath: '/workspace',
  }));
}
const changed = (...names: string[]) => names.map(name => ({ uri: file(name), status: 0 }));

test('GitHub PR diff follows committed files, not unrelated working tree changes', async t => {
  const f = fixture(t);
  f.repo.diffBetween = async (left, right) => {
    assert.equal(left, base);
    assert.equal(right, head);
    return changed('a.txt', 'c.txt');
  };
  f.open(prUri('a.txt', true), prUri('a.txt', false), 8);
  await f.next();
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 5]);
  assert.equal(f.current().modified.scheme, 'pr');
  assert.equal(JSON.parse(f.current().modified.query).prNumber, 12);
});

test('checked-out GitHub PR uses review URIs and preserves the working file editor', async t => {
  const f = fixture(t);
  f.repo.state.HEAD = { commit: head };
  f.repo.diffBetween = async () => changed('a.txt', 'c.txt');
  f.open(reviewUri('a.txt', true), file('a.txt'), 8);
  await f.next();
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/c.txt', 5]);
  assert.equal(f.current().original.scheme, 'review');
  assert.equal(f.current().modified.scheme, 'file');
});

test('unfetched PR uses the official extension’s list and skips malformed entries', async t => {
  const f = fixture(t);
  let called = false;
  f.repo.diffBetween = async () => { throw Error('missing object'); };
  f.prExt.isActive = true;
  f.prExt.exports = { repositoriesManager: { folderManagers: [{
    repository: f.repo,
    gitHubRepositories: [{
      remote: { remoteName: 'origin' },
      async getPullRequest(number: number) {
        called = true;
        assert.equal(number, 13);
        return {
          head: { sha: head },
          fileChanges: new Map<string, unknown>([
            ['a.txt', { fileName: 'a.txt', status: 3, baseCommit: base }],
            ['malformed', { fileName: '../../outside', status: 3, baseCommit: base }],
            ['b.txt', { fileName: 'b.txt', status: 3, baseCommit: base }],
          ]),
        };
      },
    }],
  }] } };
  f.open(prUri('a.txt', true, 13), prUri('a.txt', false, 13), 8);
  await f.next();
  await f.next();
  assert.ok(called);
  assert.deepEqual(f.at(), ['/workspace/b.txt', 4]);
  assert.equal(f.current().modified.scheme, 'pr');
});

test('changing direction clears the stale next-file hint', async t => {
  const f = fixture(t);
  f.show('a.txt', 8);
  await f.next();
  assert.match(f.lastHint(), /next file/);
  await f.prev();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 2]);
  assert.equal(f.lastHint(), '');
  assert.equal(f.diffs.size, 0);
});

test('leaving a diff clears its confirmation instead of moving on the next visit', async t => {
  const f = fixture(t);
  f.show('a.txt', 8);
  await f.next();
  assert.match(f.lastHint(), /next file/);
  f.show('b.txt', 4);
  assert.equal(f.lastHint(), '');
  f.show('a.txt', 8);
  await f.next();
  assert.deepEqual(f.at(), ['/workspace/a.txt', 8]);
  assert.match(f.lastHint(), /next file/);
});

test('falls back to native navigation for corrupt PR URI metadata', async t => {
  const f = fixture(t);
  f.open(new Uri('pr', file('a.txt').fsPath, 'null'), new Uri('pr', file('a.txt').fsPath, '['), 8);
  await f.next();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(f.at(), ['/workspace/a.txt', 2]);
  assert.equal(f.diffs.size, 0);
});
