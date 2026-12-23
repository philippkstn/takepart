import { describe, expect, it } from 'vitest';
import { isLate, navigate, OfflinePath, resumeDecision, type NavDeck } from './offline.ts';

/*
 * So kann der Offline-Modus schiefgehen:
 *  1. Offline blättert anders als der Server (Animationen, Ausgeblendete, Ränder).
 *  2. Nach dem Ausfall springt der Beamer zurück, weil der Server die Position nicht übernimmt.
 *  3. Die Antwort auf den letzten Schritt ging verloren, der Server ist aber schon weiter – die
 *     Übernahme hält das für fremdes Steuern und verwirft unsere Position.
 *  4. Jemand steuert während des Ausfalls von einem anderen Gerät – unsere Position überschreibt sie.
 *  5. Ein im Funkloch hängengebliebener Schritt kommt erst nach der Übernahme an: eine Folie zu weit.
 *  6. Ein Schritt eines anderen Geräts gilt fälschlich als verspätet und geht verloren.
 *  7. Zwischen Übernahme und Bestätigung wurde weitergeblättert – das geht verloren.
 *  8. Bei langem Hin- und Herblättern wächst die Liste der Positionen unbegrenzt.
 */
const deck: NavDeck = {
  ids: [10, 20, 30, 40],
  steps: new Map([[20, 2]]),
  skipped: new Set([30]),
};

describe('Offline blättern', () => {
  it('erst Animationen, dann die nächste sichtbare Folie, am Ende stehen bleiben (1)', () => {
    let at = { slideId: 10 as number | null, build: 0 };
    const seen = [at];
    for (let i = 0; i < 6; i++) {
      at = navigate(at, { action: 'step', delta: 1 }, deck) ?? at;
      seen.push(at);
    }
    expect(seen.map((p) => `${p.slideId}/${p.build}`)).toEqual(['10/0', '20/0', '20/1', '20/2', '40/0', '40/0', '40/0']);
  });

  it('zurück landet im Endzustand der Animationen (1)', () => {
    expect(navigate({ slideId: 40, build: 0 }, { action: 'step', delta: -1 }, deck)).toEqual({ slideId: 20, build: 2 });
  });

  it('gezielt erreicht man auch Ausgeblendete, Pos1/Ende nicht (1)', () => {
    const at = { slideId: 10, build: 0 };
    expect(navigate(at, { action: 'goto', slideId: 30 }, deck)).toEqual({ slideId: 30, build: 0 });
    expect(navigate(at, { action: 'jump', index: 2 }, deck)).toEqual({ slideId: 30, build: 0 });
    expect(navigate(at, { action: 'jump', index: -1, edge: true }, { ...deck, skipped: new Set([40]) })).toEqual({ slideId: 30, build: 0 });
  });
});

describe('Position nach dem Ausfall übernehmen', () => {
  const walked = () => {
    const path = new OfflinePath({ slideId: 10, build: 0 });
    path.visit({ slideId: 20, build: 0 });
    path.visit({ slideId: 20, build: 1 });
    return path;
  };

  it('Server steht noch am Ausgangspunkt: übernehmen (2)', () => {
    expect(resumeDecision({ slideId: 10, build: 0 }, walked().seen)).toBe('apply');
  });

  it('Server hat unseren letzten Schritt schon ausgeführt: trotzdem übernehmen (3)', () => {
    expect(resumeDecision({ slideId: 20, build: 0 }, walked().seen)).toBe('apply');
  });

  it('Server steht woanders – jemand anderes steuert: nicht überschreiben (4)', () => {
    expect(resumeDecision({ slideId: 40, build: 0 }, walked().seen)).toBe('keep');
    expect(resumeDecision({ slideId: 20, build: 2 }, walked().seen)).toBe('keep');
  });

  it('nach der Übernahme weitergeblättert: die nächste Übernahme gilt wieder (7)', () => {
    const path = walked();
    const taken = path.at;
    path.visit({ slideId: 40, build: 0 });
    expect(resumeDecision(taken, path.seen)).toBe('apply');
    expect(path.at).toEqual({ slideId: 40, build: 0 });
  });

  it('Hin- und Herblättern lässt die Liste nicht wachsen (8)', () => {
    const path = walked();
    for (let i = 0; i < 500; i++) path.visit({ slideId: i % 2 ? 10 : 20, build: 0 });
    expect(path.seen).toHaveLength(3);
  });
});

describe('Verspätete Befehle', () => {
  const resumed = { tab: 'a', n: 7 };
  it('Schritt desselben Tabs von vor der Übernahme wird verworfen (5)', () => {
    expect(isLate(resumed, { tab: 'a', n: 6 })).toBe(true);
    expect(isLate(resumed, { tab: 'a', n: 7 })).toBe(true);
  });
  it('spätere Schritte, andere Geräte und Befehle ohne Kennung gelten (6)', () => {
    expect(isLate(resumed, { tab: 'a', n: 8 })).toBe(false);
    expect(isLate(resumed, { tab: 'b', n: 1 })).toBe(false);
    expect(isLate(resumed, undefined)).toBe(false);
    expect(isLate(undefined, { tab: 'a', n: 1 })).toBe(false);
  });
});
