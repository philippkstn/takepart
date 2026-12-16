import { describe, expect, it } from 'vitest';
import { countLost, DEFAULT_REJOIN_HINT, nextRejoinChange, REJOIN_GRACE_MS, rejoinWanted } from './moderation.ts';

const MIN = 60_000;

describe('Beitritts-Hinweis', () => {
  it('braucht mindestens zwei Personen und zehn Prozent', () => {
    expect(rejoinWanted(1, 5)).toBe(false);
    expect(rejoinWanted(2, 5)).toBe(true);
    expect(rejoinWanted(2, 40)).toBe(false);
    expect(rejoinWanted(4, 40)).toBe(true);
    expect(rejoinWanted(0, 0)).toBe(false);
  });

  it('folgt der eingestellten Mindestzahl', () => {
    expect(rejoinWanted(1, 3, { ...DEFAULT_REJOIN_HINT, minLost: 1 })).toBe(true);
    expect(rejoinWanted(4, 10, { ...DEFAULT_REJOIN_HINT, minLost: 5 })).toBe(false);
    // Der Anteil gilt weiterhin: 1 von 40 ist zu wenig, auch wenn 1 eingestellt ist
    expect(rejoinWanted(1, 40, { ...DEFAULT_REJOIN_HINT, minLost: 1 })).toBe(false);
  });

  it('zeigt nie etwas, wenn er abgeschaltet ist', () => {
    expect(rejoinWanted(50, 60, { ...DEFAULT_REJOIN_HINT, enabled: false })).toBe(false);
  });

  it('zählt nur, wer länger als die Schonfrist weg und nicht wieder verbunden ist', () => {
    const now = 1_000_000;
    const left = new Map([
      [1, now - REJOIN_GRACE_MS - 1],
      [2, now - 1000],
      [3, now - REJOIN_GRACE_MS * 2],
    ]);
    expect(countLost(left, new Set(), now, 5 * MIN)).toBe(2);
    expect(countLost(left, new Set([3]), now, 5 * MIN)).toBe(1);
  });

  it('vergisst, wer länger als die eingestellte Zeit weg ist (gegangen oder neu beigetreten)', () => {
    const now = 100 * MIN;
    const left = new Map([
      [1, now - 6 * MIN],
      [2, now - 30 * MIN],
      [3, now - 2 * MIN],
    ]);
    expect(countLost(left, new Set(), now, 5 * MIN)).toBe(1);
    expect(countLost(left, new Set(), now, 10 * MIN)).toBe(2);
  });

  it('nennt den nächsten Zeitpunkt, an dem sich die Zählung ändert', () => {
    const now = 100 * MIN;
    const left = new Map([
      [1, now - 1000], // zählt ab Ende der Schonfrist
      [2, now - 4 * MIN], // fällt nach 5 Min. heraus
      [3, now - 20 * MIN], // längst vergessen
    ]);
    expect(nextRejoinChange(left, new Set(), now, 5 * MIN)).toBe(now - 1000 + REJOIN_GRACE_MS);
    expect(nextRejoinChange(left, new Set([1]), now, 5 * MIN)).toBe(now + MIN);
    expect(nextRejoinChange(new Map([[3, now - 20 * MIN]]), new Set(), now, 5 * MIN)).toBeNull();
  });
});
