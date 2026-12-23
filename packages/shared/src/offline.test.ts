import { describe, expect, it } from 'vitest';
import { coldStart, isLate, navigate, newNote, OfflinePath, resumeDecision, type NavDeck, type OfflinePack } from './offline.ts';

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

/*
 * Seite ohne Server geöffnet (Kaltstart oder neu geladen). Schief geht es, wenn
 *  9. die gemerkte Folie im Vorrat fehlt (inzwischen gelöscht) und der Beamer leer bleibt,
 * 10. nach dem Neuladen Code oder Anzeige-Link der laufenden Durchführung fehlen,
 * 11. Uhr und Dauer ab dem Speichern des Vorrats zählen statt ab dem Start,
 * 12. der Server später auf seinem alten Stand steht und die gemerkten Positionen fehlen (Übernahme scheitert).
 */
describe('Ohne Server öffnen', () => {
  const slide = (id: number) => ({ slide: { id }, notes: '', steps: 0, skipped: id === 30, display: {} });
  const pack = {
    presentationId: 9,
    title: 'Test',
    updatedAt: '',
    view: {
      run: { id: 0, title: 'Test', code: null, ended: false, brand: null },
      displayToken: '',
      startedAt: 5,
      serverTime: 5,
      rehearsal: false,
      slide: { id: 10 },
      state: { slideId: 10 },
      display: { run: { id: 0, code: null }, serverTime: 5 },
    },
    deck: { slides: [10, 20, 30].map(slide) },
  } as unknown as OfflinePack;

  it('neuer Start: gewählte Folie, Uhr ab jetzt, noch kein Code (11)', () => {
    const { view, at } = coldStart(pack, newNote(pack, { key: 'k', rehearsal: true, slideId: 20, now: 1000 }), 1000);
    expect(at).toEqual({ slideId: 20, build: 0 });
    expect(view).toMatchObject({ startedAt: 1000, serverTime: 1000, rehearsal: true, run: { code: null } });
  });

  it('neu geladen: Code, Anzeige-Link und Beginn der laufenden Durchführung bleiben (10)', () => {
    const note = {
      ...newNote(pack, { key: 'k', rehearsal: false, now: 1000 }),
      run: { id: 7, code: '123456', displayToken: 'tok' },
    };
    const { view } = coldStart(pack, note, 9000);
    expect(view).toMatchObject({ startedAt: 1000, serverTime: 9000, displayToken: 'tok', run: { id: 7, code: '123456', title: 'Test' } });
    expect(view.display.run).toMatchObject({ id: 7, code: '123456' });
  });

  it('gemerkte Folie gelöscht: erste sichtbare statt leer, der Weg bleibt für die Übernahme erhalten (9, 12)', () => {
    const seen = [
      { slideId: 10, build: 0 },
      { slideId: 99, build: 1 },
    ];
    const { at, seen: kept } = coldStart(pack, { ...newNote(pack, { key: 'k', rehearsal: false, now: 1 }), at: seen[1]!, seen }, 2);
    expect(at).toEqual({ slideId: 10, build: 0 });
    expect(kept).toEqual(seen);
  });

  it('unbekannte Startfolie: beginnt mit der ersten sichtbaren (9)', () => {
    expect(newNote(pack, { key: 'k', rehearsal: false, slideId: 99, now: 1 }).at).toEqual({ slideId: 10, build: 0 });
  });
});
