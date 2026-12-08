import type { Uri } from 'vscode';

export type Direction = 1 | -1;

export interface DiffEntry {
  readonly file: Uri;
  readonly left: Uri;
  readonly right: Uri;
}

export interface LocalDiffEntry extends DiffEntry {
  readonly staged: boolean;
}

export interface PullRequestDiffEntry extends DiffEntry {
  readonly fileName: string;
}

export function sameUri(a: Uri, b: Uri): boolean {
  return a.toString() === b.toString();
}

export function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function uriMetadata(uri: Uri, scheme: string): Record<string, unknown> | undefined {
  if (uri.scheme !== scheme) return undefined;
  try {
    const value: unknown = JSON.parse(uri.query);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Unexpected URI formats do not belong to an adapter we support.
  }
  return undefined;
}

// The built-in diff commands wrap to the opposite end at a file boundary.
export function crossedBoundary(before: number, after: number, direction: Direction): boolean {
  return direction === 1 ? after <= before : after >= before;
}
