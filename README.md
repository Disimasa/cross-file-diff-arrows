# Cross-File Diff Arrows

Step through changes across files with the up and down arrows in VS Code's diff toolbar, without switching to Multi Diff or losing the full file context.

## Use it

1. Open a file diff from Source Control or the official GitHub Pull Requests extension.
2. Use the built-in **Next Change** and **Previous Change** arrows in the top toolbar, or the shortcuts bound to them.
3. At a file boundary, the first click briefly shows the next or previous file in a notification. Click the same arrow again to jump directly to the change in that file. The previous diff tab closes after the new one opens, unless it is pinned or has unsaved edits.

No settings or extra toolbar buttons are needed. Cross-file navigation applies to single-file text diffs it can read; other editors and diffs it cannot analyze keep VS Code's own navigation.

## Link to a PR diff from a review

Open a file from the pull request in **GitHub Pull Requests**. On the modified (right-hand) side, place the cursor on the line and run **Cross-File Diff Arrows: Copy PR Diff Link** from the Command Palette.

The link identifies the repository, PR number, file, and one-based line on the right-hand side. Keep the optional full `head` commit when you have it, so a link from an older review can't silently jump to the same line number in a new revision. For example:

```text
vscode://disimasar.cross-file-diff-arrows/open-pr-file?owner=acme&repo=app&pr=42&path=src%2Ffoo.ts&line=27&side=right
```

Open a file diff from the matching PR in the GitHub Pull Requests extension first. The link opens its diff, not the working-tree file, and never checks out a branch. If a chat surface doesn't make `vscode://` links clickable, copy the URL and run **Cross-File Diff Arrows: Open PR Diff Link…**.

For a reusable review-agent instruction:

> For each finding on a changed line, show the file and one-based line on the PR head, followed by an **Open in PR diff** link using the Cross-File Diff Arrows format above. Percent-encode the repository-relative file path, set `side=right`, and include the full `head` commit when known. Do not invent a PR number, path, or line. Keep the ordinary GitHub link as a shareable fallback.

## Compatibility and privacy

Requires VS Code 1.143 or later. Supports ordinary text file diffs from the built-in Git extension and supported diff views from the official GitHub Pull Requests extension. If a PR's file list is unavailable, check out the PR using that extension, then reopen the diff. Binary files, Multi Diff, historical commit diffs, and the merge editor are not supported.

Cross-File Diff Arrows does not collect telemetry, read credentials, or make its own network requests. When the local Git data is incomplete, it can use the installed GitHub Pull Requests extension, which handles its own authentication and network requests. It does not mark files as viewed or modify your changes.

## Install from a VSIX

In the Extensions view, select **… → Install from VSIX…** and choose the package. If you have the development build (`local-tools.single-file-diff-arrows`), uninstall it before installing this edition to avoid duplicate arrows.

## Development

Use Node.js 22 or later. Navigation uses the bundled, pinned Microsoft line-diff computer. It does not download dependencies at runtime.

```sh
npm ci
npm test
```

The tests use the compiled extension with a mock VS Code host. For a live smoke test, run `npm run build`, then open an Extension Development Host with the **Run Extension** launch configuration. Open two changed text files in the Source Control view. Use the down arrow at the last change of the first file: the first click shows the hint, the second opens the next diff. Repeat backwards and in a GitHub Pull Requests diff when available.

The source lives in `src/`: the extension ties together native diff commands, the boundary hint, and the local Git and GitHub PR adapters. The VSIX contains only the compiled JavaScript, the bundled diff engine, the extension manifest, and listing assets.

GitHub Actions builds a VSIX on each push to `main`. It publishes to the Marketplace only when the package version increases, or when manually requested.
