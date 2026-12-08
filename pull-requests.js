'use strict';

const path = require('node:path');
const sha = value => typeof value === 'string' && /^[a-f0-9]{40,64}$/i.test(value);
const safePath = value => typeof value === 'string'
  && !!value && !value.startsWith('/') && !value.includes('\\')
  && value.split('/').every(part => part && part !== '..' && part !== '.');
function read(uri, scheme) {
  if (uri.scheme !== scheme) return undefined;
  try { return JSON.parse(uri.query); } catch { return undefined; }
}
function contextFor(input) {
  const local = read(input.original, 'review');
  if (local?.base === true && !local.isOutdated && typeof local.rootPath === 'string') {
    return { kind: 'review', base: local.commit, root: local.rootPath, file: input.modified.with({ scheme: 'file', query: '' }) };
  }
  const remote = read(input.modified, 'pr') || read(input.original, 'pr');
  if (Number.isSafeInteger(remote?.prNumber) && remote.prNumber > 0
    && sha(remote.baseCommit) && sha(remote.headCommit) && safePath(remote.fileName)) {
    return { kind: 'pr', data: remote, file: input.modified.with({ scheme: 'file', query: '' }) };
  }
  return undefined;
}

function relative(root, file) {
  return path.relative(root.fsPath, file.fsPath).split(path.sep).join('/');
}

function gitChanges(root, changes) {
  return changes.flatMap(change => {
    const file = change.renameUri || change.uri;
    if (!file) return [];
    const fileName = relative(root, file);
    const previousFileName = [3, 4].includes(change.status) && change.originalUri
      ? relative(root, change.originalUri) : undefined;
    // Convert Git API statuses to GitHub PR's change types.
    const status = ({ 0: 3, 1: 0, 2: 2, 3: 4, 4: 1, 5: 3, 6: 2, 8: 5 })[change.status];
    return safePath(fileName) && status !== undefined
      ? [{ fileName, previousFileName, status }] : [];
  });
}

function candidateEntries(vscode, root, ctx, changes, base) {
  const fileAt = name => vscode.Uri.joinPath(root, ...name.split('/'));
  const review = (uri, baseSide, commit, fileName) => uri.with({
    scheme: 'review',
    query: JSON.stringify({ path: fileName || uri.path, commit, base: baseSide, isOutdated: false, rootPath: root.path })
  });
  return changes.flatMap(change => {
    const { fileName, status, previousFileName, submoduleChange } = change;
    if (!safePath(fileName) || ![0, 1, 2, 3, 4, 5].includes(status) || submoduleChange) return [];
    const prior = [1, 4].includes(status) && safePath(previousFileName) ? previousFileName : fileName;
    const file = fileAt(fileName);
    const title = path.basename(fileName) + ' (Pull Request)';
    if (ctx.kind === 'review') {
      return [{
        file, fileName, title,
        left: review(file, true, status === 0 ? '' : base, prior),
        right: status === 2 ? review(file, false, '') : file
      }];
    }
    const prUri = (uri, isBase) => uri.with({
      scheme: 'pr',
      query: JSON.stringify({
        baseCommit: base, headCommit: ctx.data.headCommit, isBase, fileName,
        prNumber: ctx.data.prNumber, status, remoteName: ctx.data.remoteName, previousFileName
      })
    });
    return [{ file, fileName, title, left: prUri(fileAt(prior), true), right: prUri(file, false) }];
  });
}

function githubFolder(vscode, repo, ctx) {
  const extension = vscode.extensions.getExtension('GitHub.vscode-pull-request-github')
    || vscode.extensions.getExtension('GitHub.vscode-pull-request-github-insiders');
  // The PR extension already owns authentication and its content providers.
  // This adapter calls only its file-list lookup, not its tokens or clients.
  const folders = (extension?.isActive ? extension.exports : undefined)?.repositoriesManager?.folderManagers;
  if (!Array.isArray(folders)) return undefined;
  return folders.find(folder => folder.repository?.rootUri?.toString() === repo?.rootUri?.toString()
    || (ctx.kind === 'review' && folder.repository?.rootUri?.path === ctx.root));
}

const cache = new Map();
async function pullRequestEntries(vscode, api, ctx) {
  const repo = api?.getRepository(ctx.file);
  const folder = githubFolder(vscode, repo, ctx);
  const root = repo?.rootUri || folder?.repository?.rootUri;
  if (!root) return [];
  let base = ctx.kind === 'pr' ? ctx.data.baseCommit : ctx.base;
  let head = ctx.kind === 'pr' ? ctx.data.headCommit : repo?.state?.HEAD?.commit;
  const active = folder?.activePullRequest;
  if (ctx.kind === 'review' && active?.head?.sha && sha(active.head.sha)) {
    head = active.head.sha;
    if (!sha(base)) base = active.mergeBase || active.base?.sha;
  }
  if (!sha(base) || !sha(head)) return [];

  const key = [root.toString(), ctx.kind, base, head, ctx.data?.prNumber, ctx.data?.remoteName].join('|');
  let changes = cache.get(key);
  if (!changes) {
    // Prefer the already loaded list, which preserves the GitHub PR file order.
    if (active?.fileChanges?.size && active.head?.sha === head
      && (active.mergeBase || active.base?.sha) === base
      && (ctx.kind === 'review' || (active.number === ctx.data.prNumber
        && active.githubRepository?.remote?.remoteName === ctx.data.remoteName))) {
      changes = [...active.fileChanges.values()];
    }
    if (!changes?.length && repo?.diffBetween) {
      try { changes = gitChanges(root, await repo.diffBetween(base, head)); } catch {}
    }
    if (!changes?.length && ctx.kind === 'pr') {
      const remote = folder?.gitHubRepositories?.find(x => x.remote?.remoteName === ctx.data.remoteName);
      if (remote?.getPullRequest) {
        try {
          const pr = await remote.getPullRequest(ctx.data.prNumber, 'Single File Diff Arrows', true, true);
          if (pr?.head?.sha === head) {
            const files = pr.fileChanges?.size ? [...pr.fileChanges.values()]
              : await pr.getFileChangesInfo?.(folder.repository);
            changes = files?.filter(file => file.baseCommit === base);
          }
        } catch {}
      }
    }
    if (!changes?.length) return [];
    if (cache.size >= 24) cache.delete(cache.keys().next().value);
    cache.set(key, changes);
  }
  return candidateEntries(vscode, root, ctx, changes, base);
}

module.exports = { contextFor, pullRequestEntries, candidateEntries, gitChanges, relative };
