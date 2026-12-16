import { describe, expect, it } from 'vitest';
import { myPodium, podiumView } from './podium.ts';
import type { LeaderboardEntry } from './results.ts';

const entry = (participantId: number, name: string, points: number, rank: number): LeaderboardEntry => ({
  participantId,
  name,
  points,
  correct: 0,
  rank,
});
/** Fünf Personen ohne Gleichstand: Anna 1., Ben 2., Clara 3., Dana 4., Emil 5. */
const five = [entry(1, 'Anna', 500, 1), entry(2, 'Ben', 400, 2), entry(3, 'Clara', 300, 3), entry(4, 'Dana', 200, 4), entry(5, 'Emil', 100, 5)];

describe('Quiz-Finale auf dem Beamer', () => {
  it('ohne Punkte: kein Treppchen, keine Liste', () => {
    expect(podiumView([], 0, true)).toEqual({ places: [], rest: [], more: 0, total: 0 });
  });

  it('vor dem ersten Klick sind alle drei Plätze verdeckt – die übrigen stehen schon da', () => {
    const v = podiumView(five, 0, true);
    expect(v.places).toEqual([null, null, null]);
    expect(v.rest.map((e) => e.name)).toEqual(['Dana', 'Emil']);
    expect(v.total).toBe(5);
  });

  it('verdeckte Plätze verraten keine Namen und keine Punkte', () => {
    const json = JSON.stringify(podiumView(five, 1, true));
    expect(json).not.toContain('Anna');
    expect(json).not.toContain('Ben');
    expect(json).not.toContain('500');
    expect(json).toContain('Clara');
  });

  it('aufgedeckt wird von unten: erst Platz 3, dann 2, dann 1', () => {
    expect(podiumView(five, 1, true).places.map((p) => p?.names ?? null)).toEqual([null, null, ['Clara']]);
    expect(podiumView(five, 2, true).places.map((p) => p?.names ?? null)).toEqual([null, ['Ben'], ['Clara']]);
    expect(podiumView(five, 3, true).places.map((p) => p?.names ?? null)).toEqual([['Anna'], ['Ben'], ['Clara']]);
    expect(podiumView(five, 3, true).places[0]).toEqual({ rank: 1, names: ['Anna'], points: 500 });
  });

  it('ohne Aufdecken steht alles sofort da', () => {
    expect(podiumView(five, 0, false).places.every((p) => p !== null)).toBe(true);
  });

  it('Gleichstand: gemeinsamer Platz steht zusammen auf einer Stufe', () => {
    const tied = [entry(1, 'Anna', 300, 1), entry(2, 'Ben', 300, 1), entry(3, 'Clara', 200, 3), entry(4, 'Dana', 100, 4)];
    const v = podiumView(tied, 3, true);
    expect(v.places).toEqual([
      { rank: 1, names: ['Anna', 'Ben'], points: 300 },
      { rank: 3, names: ['Clara'], points: 200 },
      { rank: 4, names: ['Dana'], points: 100 },
    ]);
    expect(v.rest).toEqual([]);
  });

  it('nur zwei Personen: zwei Stufen, der erste Klick deckt die untere auf', () => {
    const two = five.slice(0, 2);
    expect(podiumView(two, 0, true).places).toEqual([null, null]);
    expect(podiumView(two, 1, true).places.map((p) => p?.names ?? null)).toEqual([null, ['Ben']]);
    expect(podiumView(two, 2, true).places.map((p) => p?.names ?? null)).toEqual([['Anna'], ['Ben']]);
  });

  it('eine Person: eine Stufe', () => {
    expect(podiumView(five.slice(0, 1), 1, true).places).toEqual([{ rank: 1, names: ['Anna'], points: 500 }]);
  });

  it('die Liste darunter zeigt höchstens sieben, der Rest wird gezählt', () => {
    const many = Array.from({ length: 30 }, (_, i) => entry(i + 1, `P${i + 1}`, 1000 - i, i + 1));
    const v = podiumView(many, 0, true);
    expect(v.rest.map((e) => e.rank)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(v.more).toBe(20);
  });
});

describe('Quiz-Finale auf dem eigenen Gerät', () => {
  it('wer nicht auf dem Treppchen steht, sieht den eigenen Platz sofort', () => {
    expect(myPodium(five, 4, 0, true)).toEqual({ rank: 4, of: 5, points: 200 });
  });

  it('auf dem Treppchen bleibt der Platz geheim, bis der Beamer ihn zeigt', () => {
    expect(myPodium(five, 1, 2, true)).toEqual({ pending: true, of: 5 });
    expect(myPodium(five, 2, 1, true)).toEqual({ pending: true, of: 5 });
    expect(myPodium(five, 2, 2, true)).toEqual({ rank: 2, of: 5, points: 400 });
    expect(myPodium(five, 1, 3, true)).toEqual({ rank: 1, of: 5, points: 500 });
  });

  it('ohne Aufdecken sofort sichtbar', () => {
    expect(myPodium(five, 1, 0, false)).toEqual({ rank: 1, of: 5, points: 500 });
  });

  it('ohne Punkte (nicht mitgespielt) kein Platz', () => {
    expect(myPodium(five, 99, 3, true)).toBeNull();
  });
});
