# Cross-File Diff Arrows

Step through changes across files with the up and down arrows in VS Code's diff toolbar, without switching to Multi Diff or losing the full file context.

![Illustrated demo: the first click shows the next-file hint; the second opens the next diff.](https://disimasar.vscode-unpkg.net/disimasar/cross-file-diff-arrows/0.2.2/extension/media/navigation-demo.gif)

## Use it

1. Open a file diff from Source Control or the official GitHub Pull Requests extension.
2. Use **Git Diff: Next Change Across Files** or **Git Diff: Previous Change Across Files** in the top toolbar.
3. At the end or beginning of a file, the first click shows a short inline hint. Click the same arrow again while the hint is visible to open the adjacent file.

By default these are extra toolbar buttons. To use the built-in arrows and the shortcuts bound to them instead, enable **Cross-File Diff Arrows: Experimental Native Toolbar** in Settings. It hides the extra pair and routes the native actions to the extension while a single-file text diff is open. Turn it off to restore stock commands. This mode uses internal workbench command behavior and can conflict with extensions that override the same commands.

## Compatibility and privacy

Requires VS Code 1.143 or later. Supports ordinary text file diffs from the built-in Git extension and supported diff views from the official GitHub Pull Requests extension. If a PR's file list is unavailable, check out the PR using that extension, then reopen the diff. Binary files, Multi Diff, historical commit diffs, and the merge editor are not supported.

Cross-File Diff Arrows does not collect telemetry, read credentials, or make its own network requests. When the local Git data is incomplete, it can use the installed GitHub Pull Requests extension, which handles its own authentication and network requests. It does not mark files as viewed or modify your changes.

## Install from a VSIX

In the Extensions view, select **… → Install from VSIX…** and choose the package. If you have the development build (`local-tools.single-file-diff-arrows`), uninstall it before installing this edition to avoid duplicate arrows.

## Development

Use Node.js 22 or later. The experimental mode uses the bundled, pinned Microsoft line-diff computer. It does not download dependencies at runtime.

```sh
npm ci
npm test
```

The tests use the compiled extension with a mock VS Code host. For a live smoke test, run `npm run build`, then open an Extension Development Host with the **Run Extension** launch configuration. Open two changed text files in the Source Control view. Use the down arrow at the last change of the first file: the first click shows the hint, the second opens the next diff. Repeat backwards and in a GitHub Pull Requests diff when available.

The source lives in `src/`: the extension ties together native diff commands, the boundary hint, and the local Git and GitHub PR adapters. The VSIX contains only the compiled JavaScript, the bundled diff engine, the extension manifest, and listing assets.

GitHub Actions builds a VSIX on each push to `main`. It publishes to the Marketplace only when the package version increases, or when manually requested.
