import * as vscode from 'vscode';
import { activeDiff } from './diff-editor';

export const stockCommands = {
  1: 'workbench.action.compareEditor.nextChange',
  [-1]: 'workbench.action.compareEditor.previousChange',
} as const;

const contextKey = 'crossFileDiffArrows.nativeToolbarActive';

type Navigate = (direction: 1 | -1, origin?: vscode.Uri) => Promise<void>;

// Workbench command shadowing is deliberately opt-in. The same registration
// serves both mouse and keyboard and stays in place for the whole diff session.
export class NativeToolbar implements vscode.Disposable {
  private bindings: vscode.Disposable[] = [];
  private blocked = false;

  constructor(private readonly navigate: Navigate) {}

  get active(): boolean {
    return this.bindings.length > 0;
  }

  update(): void {
    const requested = vscode.workspace.getConfiguration('crossFileDiffArrows')
      .get('experimentalNativeToolbar', false);
    if (!requested) this.blocked = false;
    const target = requested && !this.blocked && activeDiff() !== undefined;
    if (target === this.active) return;

    if (!target) {
      this.dispose();
      return;
    }
    try {
      for (const direction of [1, -1] as const) {
        this.bindings.push(vscode.commands.registerCommand(stockCommands[direction], (origin?: vscode.Uri) =>
          this.navigate(direction, origin)));
      }
      void vscode.commands.executeCommand('setContext', contextKey, true);
    } catch {
      this.blocked = true;
      this.dispose();
      void vscode.window.showWarningMessage('Cross-File Diff Arrows could not take over the native toolbar. Extension arrows are still available.');
    }
  }

  dispose(): void {
    if (!this.active) return;
    for (const binding of this.bindings) binding.dispose();
    this.bindings = [];
    void vscode.commands.executeCommand('setContext', contextKey, false);
  }
}
