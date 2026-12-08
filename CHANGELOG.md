# Changelog

## Unreleased

- Show a short, native VS Code notification with the destination file name instead of placing a hint in the code.
- Reuse the review space when switching files, preserving pinned tabs and tabs with unsaved edits.

## 0.2.4

- Removed the illustrated demo from the Marketplace listing. The icon is unchanged.
- Native toolbar navigation is on by default, with no second set of buttons or experimental setting.

## 0.2.3

- Added deep links to a changed file and a line in a GitHub pull request diff.
- Added an opt-in experimental mode for the native toolbar and its shortcuts, with no second set of buttons.
- Made the file boundary hint easier to spot near the change.
- Open the next or previous diff directly at the target change when the boundary can be determined from the open documents.
- Migrated the extension and navigation tests to strict TypeScript.

## 0.2.2

- Added a Marketplace icon and an animated guide to cross-file navigation.
- Navigation behavior is unchanged.

## 0.2.1

- First Marketplace release, with cross-file navigation for Git diffs and GitHub pull requests.
