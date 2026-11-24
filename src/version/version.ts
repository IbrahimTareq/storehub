import type { ParsedCommit } from '../git/commits.js';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Next app version from the commits since the current one.
 * A user-facing `feat` (or any user-facing breaking change) is a MINOR bump;
 * everything else is a PATCH bump. Phase 1 never bumps MAJOR: a breaking
 * user-facing change is still only a minor bump.
 * Throws `Version <v> is not x.y.z` unless `current` is three integers.
 */
export function nextVersion(current: string, commits: ParsedCommit[]): string {
  const m = SEMVER.exec(current);
  if (!m) throw new Error(`Version ${current} is not x.y.z`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const minorBump = commits.some((c) => c.userFacing && (c.type === 'feat' || c.breaking));
  return minorBump ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}
