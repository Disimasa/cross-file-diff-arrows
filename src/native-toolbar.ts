import * as vscode from 'vscode';
import { activeDiff, sameDiff } from './diff-editor';
import type { Direction } from './model';

const stockCommands: Record<Direction, string> = {
  1: 'workbench.action.compareEditor.nextChange',
  [-1]: 'workbench.action.compareEditor.previousChange',
};

type Navigate = (direction: Direction, origin?: vscode.Uri) => Promise<void>;

// Use the stock button IDs only while a single-file text diff is active.
// Registration can fail if another extension registered the same command.
export class NativeToolbar implements vscode.Disposable {
  private bindings: vscode.Disposable[] = [];
  private blocked = false;
  private stockDiff: vscode.TabInputTextDiff | undefined;

  constructor(private readonly navigate: Navigate) {}

  get active(): boolean {
    return this.bindings.length > 0;
  }

  update(): void {
    const input = activeDiff();
    if (this.stockDiff && !sameDiff(input, this.stockDiff)) this.stockDiff = undefined;
    const target = input !== undefined && !this.blocked && this.stockDiff === undefined;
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
    } catch {
      this.blocked = true;
      this.dispose();
    }
  }

  // A diff outside our size/computation limits keeps stock navigation until
  // the user leaves that diff. Don't unregister and reregister on every click.
  useStockFor(input: vscode.TabInputTextDiff): void {
    if (!sameDiff(activeDiff(), input)) return;
    this.stockDiff = input;
    this.dispose();
  }

  dispose(): void {
    for (const binding of this.bindings) binding.dispose();
    this.bindings = [];
  }
}
