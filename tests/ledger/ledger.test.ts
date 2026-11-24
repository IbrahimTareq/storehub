import { describe, expect, it } from 'vitest';
import { findBuild, lastOnTrack, latestUnreleased, markTrack, previousBuild, recordBuild } from '../../src/ledger/ledger.js';
import type { Ledger } from '../../src/config/schema.js';
import type { BuildEvent } from '../../src/types.js';

const ev = (n: string, over: Partial<BuildEvent> = {}): BuildEvent => ({ app: 'a', platform: 'android', version: '1.0.0', buildNumber: n, commitSha: `sha${n}`, ...over });
const empty: Ledger = { builds: [] };
const T = '2026-01-01T00:00:00Z';

function ledgerOf(...nums: string[]): Ledger {
  return nums.reduce((l, n) => recordBuild(l, ev(n), T).ledger, empty);
}

describe('recordBuild', () => {
  it('appends a new build with empty tracks and receivedAt', () => {
    const r = recordBuild(empty, ev('1'), T);
    expect(r.isNew).toBe(true);
    expect(r.ledger.builds).toEqual([{ ...ev('1'), tracks: [], receivedAt: T }]);
  });
  it('recording the same event twice gives one build and isNew false', () => {
    const first = recordBuild(empty, ev('1'), T);
    const second = recordBuild(first.ledger, ev('1'), '2027-01-01T00:00:00Z');
    expect(second.isNew).toBe(false);
    expect(second.ledger).toBe(first.ledger);
    expect(second.ledger.builds).toHaveLength(1);
  });
  it('identifies builds by platform + buildNumber', () => {
    const l = recordBuild(recordBuild(empty, ev('1'), T).ledger, ev('1', { platform: 'ios' }), T);
    expect(l.isNew).toBe(true);
    expect(l.ledger.builds).toHaveLength(2);
  });
  it('does not mutate the input', () => {
    const snap = structuredClone(empty);
    recordBuild(empty, ev('1'), T);
    expect(empty).toEqual(snap);
  });
});

describe('markTrack', () => {
  it('adds the track with timestamp', () => {
    const l = markTrack(ledgerOf('1'), '1', 'internal', T);
    expect(findBuild(l, '1')?.tracks).toEqual([{ track: 'internal', at: T }]);
  });
  it('is a no-op when already marked', () => {
    const l = markTrack(ledgerOf('1'), '1', 'internal', T);
    const again = markTrack(l, '1', 'internal', '2027-01-01T00:00:00Z');
    expect(again.builds[0]?.tracks).toHaveLength(1);
    expect(again.builds[0]?.tracks[0]?.at).toBe(T);
  });
  it('throws for an unknown build', () => {
    expect(() => markTrack(ledgerOf('1'), '9', 'internal', T)).toThrow('Build 9 is not in the ledger');
  });
  it('does not mutate the input', () => {
    const l = ledgerOf('1');
    const snap = structuredClone(l);
    markTrack(l, '1', 'internal', T);
    expect(l).toEqual(snap);
  });
  it('only touches android builds', () => {
    const l = recordBuild(empty, ev('1', { platform: 'ios' }), T).ledger;
    expect(() => markTrack(l, '1', 'internal', T)).toThrow('Build 1 is not in the ledger');
  });
});

describe('findBuild / previousBuild', () => {
  it('finds a build or null', () => {
    const l = ledgerOf('1');
    expect(findBuild(l, '1')?.buildNumber).toBe('1');
    expect(findBuild(l, '2')).toBeNull();
  });
  it('previous is by ledger order, not numeric/string order', () => {
    const l = ledgerOf('10', '9', '11');
    expect(previousBuild(l, '9')?.buildNumber).toBe('10');
    expect(previousBuild(l, '11')?.buildNumber).toBe('9');
    expect(previousBuild(l, '10')).toBeNull();
    expect(previousBuild(l, '99')).toBeNull();
  });
  it('skips ios builds when walking back', () => {
    let l = ledgerOf('1');
    l = recordBuild(l, ev('2', { platform: 'ios' }), T).ledger;
    l = recordBuild(l, ev('3'), T).ledger;
    expect(previousBuild(l, '3')?.buildNumber).toBe('1');
  });
});

describe('lastOnTrack', () => {
  it('returns the build most recently marked on the track', () => {
    let l = ledgerOf('1', '2');
    l = markTrack(l, '2', 'production', '2026-01-01T00:00:00Z');
    l = markTrack(l, '1', 'production', '2026-02-01T00:00:00Z');
    expect(lastOnTrack(l, 'production')?.buildNumber).toBe('1');
  });
  it('breaks ties by ledger order', () => {
    let l = ledgerOf('1', '2');
    l = markTrack(l, '1', 'internal', T);
    l = markTrack(l, '2', 'internal', T);
    expect(lastOnTrack(l, 'internal')?.buildNumber).toBe('2');
  });
  it('returns null when none', () => {
    expect(lastOnTrack(ledgerOf('1'), 'beta')).toBeNull();
  });
});

describe('latestUnreleased', () => {
  it('skips builds marked production', () => {
    let l = ledgerOf('1', '2');
    l = markTrack(l, '1', 'internal', T);
    l = markTrack(l, '2', 'internal', T);
    l = markTrack(l, '2', 'production', T);
    expect(latestUnreleased(l)?.buildNumber).toBe('1');
  });
  it('picks the newest by ledger order and ignores builds not on internal', () => {
    let l = ledgerOf('10', '9', '11');
    l = markTrack(l, '10', 'internal', T);
    l = markTrack(l, '9', 'internal', T);
    expect(latestUnreleased(l)?.buildNumber).toBe('9');
  });
  it('returns null when nothing qualifies', () => {
    expect(latestUnreleased(ledgerOf('1'))).toBeNull();
  });
});
