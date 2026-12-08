export const PR_LINK_AUTHORITY = 'disimasar.cross-file-diff-arrows';
export const PR_LINK_PATH = '/open-pr-file';

export interface PullRequestLink {
  readonly owner: string;
  readonly repo: string;
  readonly pr: number;
  readonly path: string;
  readonly line: number;
  readonly head?: string;
}

interface LinkComponents {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment?: string;
}

const keys = new Set(['owner', 'repo', 'pr', 'path', 'path64', 'line', 'side', 'head']);

export function isRepositoryPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && !/[\\:\x00-\x1f\x7f]/.test(value)
    && value.split('/').every(part => Boolean(part) && part !== '.' && part !== '..');
}

export function isHead(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
}

function positive(value: string | undefined, max = Number.MAX_SAFE_INTEGER): number | undefined {
  if (value === undefined || !/^[1-9][0-9]*$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= max ? number : undefined;
}

function read(query: string, stringInput: boolean): Map<string, string> | undefined {
  if (query.length > 16000) return undefined;
  const fields = new Map<string, string>();
  for (const field of query.split('&')) {
    const index = field.indexOf('=');
    const key = field.slice(0, index);
    if (index < 0 || !keys.has(key) || fields.has(key)) return undefined;
    const value = field.slice(index + 1);
    // VS Code already percent-decodes the query before passing it to a URI handler.
    // Always use path64 for names with '&' or '%' so the transport is unambiguous.
    fields.set(key, stringInput ? decodeURIComponent(value) : value);
  }
  return fields;
}

export function parsePullRequestLink(input: string | LinkComponents): PullRequestLink | undefined {
  try {
    let components: LinkComponents;
    if (typeof input === 'string') {
      const match = input.trim().match(/^([a-z0-9-]+):\/\/([a-z0-9.\-]+)(\/[^?#]*)\?([^#]+)$/i);
      if (!match) return undefined;
      const [, scheme = '', authority = '', path = '', query = ''] = match;
      components = { scheme, authority, path, query };
    } else {
      components = input;
    }
    const { scheme, authority, path, query, fragment } = components;
    if (!['vscode', 'vscode-insiders'].includes(scheme.toLowerCase())
      || authority.toLowerCase() !== PR_LINK_AUTHORITY || path !== PR_LINK_PATH || fragment) return undefined;

    const fields = read(query, typeof input === 'string');
    if (!fields) return undefined;
    const owner = fields.get('owner');
    const repo = fields.get('repo');
    const pr = positive(fields.get('pr'));
    const line = positive(fields.get('line'), 10_000_000);
    const head = fields.get('head');
    const side = fields.get('side');
    const packed = fields.get('path64');
    let file = fields.get('path');
    if (packed !== undefined) {
      if (file !== undefined || !/^[a-z0-9_-]+$/i.test(packed)) return undefined;
      file = Buffer.from(packed, 'base64url').toString('utf8');
      if (Buffer.from(file, 'utf8').toString('base64url') !== packed) return undefined;
    } else if (file && /[&%]/.test(file)) {
      return undefined;
    }
    if (!owner || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner)
      || !repo || !/^[a-z0-9_.-]{1,100}$/i.test(repo) || repo === '.' || repo === '..'
      || !pr || !line || !isRepositoryPath(file) || (side !== undefined && side !== 'right')
      || (head !== undefined && !isHead(head))) return undefined;

    return { owner, repo, pr, path: file, line, head: head?.toLowerCase() };
  } catch {
    return undefined;
  }
}

export function formatPullRequestLink(link: PullRequestLink, scheme = 'vscode'): string {
  const values = [['owner', link.owner], ['repo', link.repo], ['pr', String(link.pr)], ['line', String(link.line)], ['side', 'right']];
  if (/[&%]/.test(link.path)) values.push(['path64', Buffer.from(link.path, 'utf8').toString('base64url')]);
  else values.push(['path', link.path]);
  if (link.head) values.push(['head', link.head]);
  const query = values.map(([key, value]) => `${key}=${encodeURIComponent(value!)}`).join('&');
  return `${scheme}://${PR_LINK_AUTHORITY}${PR_LINK_PATH}?${query}`;
}
