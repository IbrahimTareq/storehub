export interface Commit {
  sha: string;
  message: string;
}

export interface ParsedCommit extends Commit {
  type: string | null;
  scope: string | null;
  subject: string;
  breaking: boolean;
  userFacing: boolean;
}

const HEADER = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/;
const USER_FACING_TYPES = new Set(['feat', 'fix']);

export function parseCommit(c: Commit): ParsedCommit {
  const lines = c.message.split('\n');
  const header = (lines[0] ?? '').trim();
  const body = lines.slice(1);
  const m = HEADER.exec(header);
  const optedIn = body.some((l) => l.trim().toLowerCase() === 'user-facing: true');
  if (!m) {
    return { ...c, type: null, scope: null, subject: header, breaking: false, userFacing: optedIn };
  }
  const type = m[1]!.toLowerCase();
  const breaking = m[3] === '!' || body.some((l) => /^BREAKING[ -]CHANGE:/.test(l));
  return {
    ...c,
    type,
    scope: m[2] || null,
    subject: m[4]!.trim(),
    breaking,
    userFacing: USER_FACING_TYPES.has(type) || optedIn,
  };
}

export function userFacingCommits(cs: Commit[]): ParsedCommit[] {
  return cs.map(parseCommit).filter((c) => c.userFacing);
}
