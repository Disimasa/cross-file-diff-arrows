import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { join, resolve, sep } from 'node:path';

type Link = { owner: string; repo: string; pr: number; path: string; line: number; head?: string };
const root = resolve('dist');
const { formatPullRequestLink, parsePullRequestLink } = require(join(root, 'pr-link-format.js')) as {
  formatPullRequestLink(link: Link, scheme?: string): string;
  parsePullRequestLink(input: unknown): Link | undefined;
};
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const target = { owner: 'Example', repo: 'Project', pr: 7, path: 'src/part + [one].ts', line: 42, head };

test('links round trip as Markdown-ready strings and as percent-decoded VS Code URI components', () => {
  for (const path of [target.path, 'src/has&percent%.ts', 'src/тест.ts']) {
    const link = { ...target, path };
    const text = formatPullRequestLink(link, 'vscode-insiders');
    assert.deepEqual(parsePullRequestLink(text), link);
    const url = new URL(text);
    assert.deepEqual(parsePullRequestLink({
      scheme: 'vscode-insiders', authority: url.hostname, path: url.pathname,
      query: decodeURIComponent(url.search.slice(1)),
    }), link);
  }
});

test('rejects invalid authorities, duplicates, foreign paths, and imprecise lines or revisions', () => {
  const valid = formatPullRequestLink(target);
  for (const bad of [valid.replace('disimasar.', 'attacker.'), valid + '&line=7',
    valid.replace(/path=[^&]+/, 'path=..%2Fsecret'), valid.replace(/path=[^&]+/, 'path=C%3A%2Fsecret'),
    valid.replace('line=42', 'line=0'), valid.replace('line=42', 'line=4.2'),
    valid.replace('side=right', 'side=left'), valid.replace(head, 'short'), valid + '#left']) {
    assert.equal(parsePullRequestLink(bad), undefined, bad);
  }
});

class Uri {
  constructor(readonly scheme: string, readonly path: string, readonly query = '') {}
  get fsPath() { return this.path; }
  toString() { return `${this.scheme}:${this.path}?${this.query}`; }
  with({ scheme = this.scheme, query = this.query }) { return new Uri(scheme, this.path, query); }
  static file(path: string) { return new Uri('file', path); }
  static joinPath(root: Uri, ...parts: string[]) { return new Uri(root.scheme, root.path + '/' + parts.join('/')); }
}

class Diff {
  constructor(readonly original: Uri, readonly modified: Uri) {}
}

const workspace = Uri.file('/workspace');
function pr(path: string, status = 3) {
  const make = (left: boolean) => new Uri('pr', '/workspace/' + path, JSON.stringify({
    baseCommit: base, headCommit: head, isBase: left, fileName: path, prNumber: 7, remoteName: 'origin', status,
  }));
  return new Diff(make(true), make(false));
}

function fixture(diff: Diff, size = 100) {
  const calls: unknown[][] = [];
  const warnings: string[] = [];
  const writes: string[] = [];
  const remote = { host: 'github.com', owner: 'Example', repositoryName: 'Project', remoteName: 'origin' };
  const gitRepo = {
    rootUri: workspace, state: {},
    diffBetween: async () => [
      { uri: Uri.joinPath(workspace, ...target.path.split('/')), status: 5 },
      { uri: Uri.joinPath(workspace, 'src', 'sibling.ts'), status: 5 },
    ],
  };
  const rootFolder = { repository: gitRepo, gitHubRepositories: [{ remote }] };
  const extension = { isActive: true, exports: { repositoriesManager: { folderManagers: [rootFolder] } } };
  const tab = { input: diff };
  const group = { viewColumn: 2, activeTab: tab, tabs: [tab] };
  const vscode = {
    Uri, TabInputTextDiff: Diff,
    Range: class { constructor(readonly startLine: number, readonly startChar: number, readonly endLine: number, readonly endChar: number) {} },
    extensions: { getExtension: (name: string) => name === 'vscode.git'
      ? { activate: async () => ({ getAPI: () => ({ getRepository: () => gitRepo }) }) } : extension },
    window: {
      tabGroups: { all: [group], activeTabGroup: group },
      activeTextEditor: { document: { uri: diff.modified }, selection: { active: { line: 0 } } },
      showWarningMessage: (message: string) => warnings.push(message),
      setStatusBarMessage: () => undefined,
    },
    workspace: { openTextDocument: async () => ({ lineCount: size }) },
    commands: { executeCommand: async (...args: unknown[]) => { calls.push(args); } },
    env: { uriScheme: 'vscode', clipboard: { writeText: async (link: string) => { writes.push(link); } } },
  };
  type Loader = (this: unknown, id: string, ...args: unknown[]) => unknown;
  const loader = Module as typeof Module & { _load: Loader };
  const original = loader._load;
  try {
    for (const key of Object.keys(require.cache)) if (key.startsWith(root + sep)) delete require.cache[key];
    loader._load = function (id, ...args) { return id === 'vscode' ? vscode : original.call(this, id, ...args); };
    const api = require(join(root, 'pr-links.js')) as {
      openPullRequestLink(link: string): Promise<void>;
      copyCurrentPullRequestLink(): Promise<void>;
    };
    return { ...api, calls, warnings, writes, remote };
  } finally { loader._load = original; }
}

test('reuses the open PR comparison and reveals a one-based line on the right', async () => {
  const diff = pr(target.path);
  const f = fixture(diff);
  await f.openPullRequestLink(formatPullRequestLink(target));
  assert.equal(f.warnings.length, 0);
  assert.deepEqual(f.calls[0]?.slice(0, 3), ['vscode.diff', diff.original, diff.modified]);
  assert.equal((f.calls[0]?.[4] as { selection: { startLine: number } }).selection.startLine, 41);
  await f.copyCurrentPullRequestLink();
  assert.deepEqual(parsePullRequestLink(f.writes[0]), { ...target, line: 1 });
});

test('opens a sibling of a normal PR diff without checking out the PR', async () => {
  const f = fixture(pr(target.path));
  await f.openPullRequestLink(formatPullRequestLink({ ...target, path: 'src/sibling.ts', line: 1 }));
  assert.equal(f.warnings.length, 0);
  assert.equal(f.calls[0]?.[0], 'vscode.diff');
  const right = f.calls[0]?.[2] as Uri;
  assert.equal(right.scheme, 'pr');
  assert.equal(right.path, '/workspace/src/sibling.ts');
  assert.equal((f.calls[0]?.[4] as { selection: { startLine: number } }).selection.startLine, 0);
});

test('never opens a mismatched repo, stale head, missing file, deleted file or out-of-range line', async () => {
  const f = fixture(pr(target.path), 2);
  for (const link of [{ ...target, repo: 'Wrong' }, { ...target, head: base },
    { ...target, path: 'no-such-file.ts' }, target]) {
    await f.openPullRequestLink(formatPullRequestLink(link));
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.warnings.length, 4);
  const deleted = fixture(pr(target.path, 2));
  await deleted.openPullRequestLink(formatPullRequestLink({ ...target, line: 1 }));
  assert.equal(deleted.calls.length, 0);
  assert.match(deleted.warnings[0] ?? '', /deleted/);
});
