import { describe, expect, it } from 'vitest';
import {
  manualBuildsOutcome,
  markBuildsOrigin,
  planSync,
  syncedImageConfig,
  usableSourceKey,
  type SyncPage,
  type SyncSlide,
} from './index.ts';

/**
 * Abgleich einer mit Google Slides verknüpften Präsentation: Die Seiten des
 * aktuellen Exports werden den vorhandenen Bildfolien zugeordnet.
 *
 * Was schiefgehen kann:
 *  - unveränderter Foliensatz erzeugt Einfügungen/Löschungen statt nur neuer Bilder
 *  - eine neue Seite in der Mitte landet vor einer Abstimmung, die zur vorigen Folie gehört
 *  - eine angehängte Seite landet hinter den interaktiven Schlussfolien statt hinter der letzten Bildfolie
 *  - in Google gelöschte Seiten bleiben stehen – oder es werden Folien gelöscht, die nie aus Google kamen
 *  - in Google umsortierte Seiten werden gelöscht und neu angelegt (Notizen/Ergebnisse weg)
 *  - erste Verknüpfung eines früher per PDF importierten Decks ordnet nicht zu, weil Kennungen fehlen
 *  - leere oder doppelte Überschriften paaren falsche Folien
 *  - mehrere neue Seiten hintereinander geraten in falsche Reihenfolge
 *  - eine ganz andere Datei (PowerPoint: anderes Deck) löscht alle verknüpften Folien und legt alles neu an,
 *    statt als fremd erkannt zu werden – oder ein echter Abgleich mit vielen neuen Seiten gilt als fremd
 *
 * Umsortieren (die Reihenfolge der Quelle gilt):
 *  - in der Quelle umsortierte Seiten bleiben hier in der alten Reihenfolge stehen
 *  - eine Abstimmung hinter einer Folie bleibt beim Umsortieren an der alten Stelle zurück, statt mitzuwandern
 *  - interaktive Folien vor der ersten Bildfolie werden mitverschoben
 *  - unveränderte Reihenfolge meldet trotzdem eine Umsortierung (unnötige Version)
 *  - Bildfolien ohne Zuordnung (eigene Bilder, wegen Ergebnissen behaltene) gehen verloren oder erscheinen doppelt
 *  - eine neue Seite landet nach dem Umsortieren an der alten statt an der neuen Stelle
 */

const img = (id: number, title: string, sourceKey: string | null = null): SyncSlide => ({ id, type: 'image', title, sourceKey });
const poll = (id: number): SyncSlide => ({ id, type: 'poll', title: 'Abstimmung', sourceKey: null });
const page = (key: string | null, title: string): SyncPage => ({ key, title });

describe('planSync', () => {
  const linked = [img(1, 'Start', 'p1'), img(2, 'Ziele', 'p2'), poll(10), img(3, 'Ende', 'p3'), poll(11)];

  it('ersetzt bei unverändertem Foliensatz nur die Bilder', () => {
    const plan = planSync(linked, [page('p1', 'Start'), page('p2', 'Ziele'), page('p3', 'Ende')]);
    expect(plan).toEqual({
      replace: [
        { slideId: 1, page: 0 },
        { slideId: 2, page: 1 },
        { slideId: 3, page: 2 },
      ],
      insert: [],
      remove: [],
      unmatched: [],
      foreign: false,
      order: null,
      anchors: [],
      orphans: [],
    });
  });

  it('fügt eine neue Seite in der Mitte vor der nächsten zugeordneten Folie ein (hinter der Abstimmung)', () => {
    const plan = planSync(linked, [page('p1', 'Start'), page('p2', 'Ziele'), page('p9', 'Neu'), page('p3', 'Ende')]);
    expect(plan.insert).toEqual([{ page: 2, before: 3 }]);
    expect(plan.remove).toEqual([]);
  });

  it('hängt neue Seiten am Ende direkt hinter die letzte Bildfolie, in ihrer Reihenfolge', () => {
    const plan = planSync(linked, [page('p1', 'Start'), page('p2', 'Ziele'), page('p3', 'Ende'), page('p8', 'A'), page('p9', 'B')]);
    expect(plan.insert).toEqual([
      { page: 3, after: 3 },
      { page: 4, after: 3 },
    ]);
  });

  it('entfernt in Google gelöschte Seiten, aber nie Folien ohne Google-Kennung', () => {
    const slides = [...linked, img(4, 'Eigenes Bild')];
    const plan = planSync(slides, [page('p1', 'Start'), page('p3', 'Ende')]);
    expect(plan.remove).toEqual([2]);
    expect(plan.unmatched).toEqual([4]);
  });

  it('ordnet umsortierte Seiten über die Kennung an Ort und Stelle zu', () => {
    const plan = planSync(linked, [page('p3', 'Ende'), page('p1', 'Start'), page('p2', 'Ziele')]);
    expect(plan.replace).toEqual([
      { slideId: 1, page: 1 },
      { slideId: 2, page: 2 },
      { slideId: 3, page: 0 },
    ]);
    expect(plan.insert).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('ordnet beim ersten Verknüpfen ohne Kennungen bei gleicher Anzahl der Reihe nach zu, auch mit geänderten Überschriften', () => {
    const plan = planSync([img(1, 'Alt'), poll(10), img(2, 'Zwei')], [page('p1', 'Neu'), page('p2', 'Zwei!')]);
    expect(plan.replace).toEqual([
      { slideId: 1, page: 0 },
      { slideId: 2, page: 1 },
    ]);
  });

  it('ordnet ohne Kennungen bei anderer Anzahl über die Überschriften zu und behält Unzugeordnetes', () => {
    const plan = planSync(
      [img(1, 'Start'), img(2, 'Weg'), img(3, 'Ende')],
      [page('a', 'Start'), page('b', 'Mitte'), page('c', 'Ende'), page('d', 'Danke')],
    );
    expect(plan.replace).toEqual([
      { slideId: 1, page: 0 },
      { slideId: 3, page: 2 },
    ]);
    expect(plan.insert).toEqual([
      { page: 1, before: 3 },
      { page: 3, after: 3 },
    ]);
    expect(plan.remove).toEqual([]);
    expect(plan.unmatched).toEqual([2]);
  });

  it('paart leere Überschriften nie und doppelte nur der Reihe nach', () => {
    const plan = planSync([img(1, ''), img(2, 'Teil'), img(3, 'Teil')], [page(null, ''), page(null, 'Teil')]);
    expect(plan.replace).toEqual([{ slideId: 2, page: 1 }]);
    expect(plan.insert).toEqual([{ page: 0, before: 2 }]);
    expect(plan.unmatched).toEqual([1, 3]);
  });

  it('legt ohne jede Zuordnung alles am Ende an', () => {
    const plan = planSync([poll(10)], [page('p1', 'A'), page('p2', 'B')]);
    expect(plan.insert).toEqual([
      { page: 0, end: true },
      { page: 1, end: true },
    ]);
  });

  it('erkennt eine fremde Datei: verknüpfte Folien, aber keine einzige Kennung passt', () => {
    const plan = planSync(linked, [page('x1', 'Start'), page('x2', 'Ziele'), page('x3', 'Ende')]);
    expect(plan.foreign).toBe(true);
  });

  it('hält einen Abgleich mit mindestens einer passenden Kennung nie für fremd', () => {
    const plan = planSync(linked, [page('p1', 'Start'), page('n1', 'Neu'), page('n2', 'Neu 2'), page('n3', 'Neu 3')]);
    expect(plan.foreign).toBe(false);
  });

  it('hält die erste Verknüpfung (noch keine Kennungen) nie für fremd', () => {
    const plan = planSync([img(1, 'Start'), img(2, 'Ende')], [page('x1', 'Anders'), page('x2', 'Ganz anders'), page('x3', 'Neu')]);
    expect(plan.foreign).toBe(false);
  });
});

describe('planSync: Reihenfolge der Quelle', () => {
  // Abstimmung 10 gehört zu „Ziele“, 11 zu „Ende“, 9 steht vor allen Bildfolien
  const linked = [poll(9), img(1, 'Start', 'p1'), img(2, 'Ziele', 'p2'), poll(10), img(3, 'Ende', 'p3'), poll(11)];

  it('übernimmt umsortierte Seiten; Abstimmungen wandern mit ihrer Folie, Folien davor bleiben vorn', () => {
    const plan = planSync(linked, [page('p3', 'Ende'), page('p1', 'Start'), page('p2', 'Ziele')]);
    expect(plan.order).toEqual([9, 3, 11, 1, 2, 10]);
    expect(plan.insert).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('meldet bei unveränderter Reihenfolge keine Umsortierung', () => {
    const plan = planSync(linked, [page('p1', 'Start'), page('p2', 'Ziele'), page('p3', 'Ende')]);
    expect(plan.order).toBeNull();
  });

  it('nimmt Bildfolien ohne Zuordnung und zu entfernende mit ihrer vorigen Folie mit – keine fehlt, keine doppelt', () => {
    const slides = [img(1, 'Start', 'p1'), img(5, 'Eigenes Bild'), img(2, 'Ziele', 'p2'), img(6, 'Weg', 'p6'), img(3, 'Ende', 'p3')];
    const plan = planSync(slides, [page('p2', 'Ziele'), page('p1', 'Start'), page('p3', 'Ende')]);
    expect(plan.order).toEqual([2, 6, 1, 5, 3]);
    expect(plan.remove).toEqual([6]);
    expect(plan.unmatched).toEqual([5]);
  });

  it('fügt eine neue Seite nach dem Umsortieren an ihrer neuen Stelle ein', () => {
    const plan = planSync(linked, [page('p2', 'Ziele'), page('p9', 'Neu'), page('p1', 'Start'), page('p3', 'Ende')]);
    expect(plan.order).toEqual([9, 2, 10, 1, 3, 11]);
    // vor „Start“ – das nach dem Umsortieren hinter „Ziele“ und seiner Abstimmung steht
    expect(plan.insert).toEqual([{ page: 1, before: 1 }]);
  });
});

/**
 * Platzhalter-Folien (aus dem Add-in in PowerPoint bzw. Google Slides eingefügt): Die Seite trägt
 * die Kennung einer TakePart-Folie (`anchor`) und bestimmt deren Stelle – sie ist nie ein Bild.
 *
 * Was schiefgehen kann:
 *  - die Seite des Platzhalters wird als neue Bildfolie angelegt oder ersetzt das Bild einer Bildfolie
 *  - Platzhalter zählen bei der ersten Verknüpfung mit (gleiche Anzahl der Reihe nach) und verschieben die Zuordnung
 *  - die Überschrift eines Platzhalters paart eine Bildfolie
 *  - in der Quelle verschobene Platzhalter bleiben hier an der alten Stelle
 *  - ein in der Quelle gelöschter Platzhalter lässt seine Folie stehen – oder es verschwinden
 *    interaktive Folien, die nie einen Platzhalter hatten (im Editor angelegt)
 *  - ein doppelter Platzhalter (Folie in PowerPoint dupliziert) verknüpft zweimal oder wird zum Bild
 *  - ein Platzhalter einer anderen Präsentation (kopiert) oder einer gelöschten Folie wird zum Bild
 *  - ein Platzhalter mit der Kennung einer Bildfolie überschreibt deren Bild
 */
describe('planSync: Platzhalter für TakePart-Folien', () => {
  const anchored = (id: number): SyncSlide => ({ id, type: 'poll', title: '', sourceKey: `tp:${id}` });
  const marker = (anchor: number, key: string | null = `k${anchor}`): SyncPage => ({ key, title: 'Abstimmung: Wie geht es?', anchor });

  it('ordnet den Platzhalter seiner Folie zu, ohne Bild', () => {
    const slides = [img(1, 'Start', 'p1'), anchored(20), img(2, 'Ende', 'p2')];
    const plan = planSync(slides, [page('p1', 'Start'), marker(20), page('p2', 'Ende')]);
    expect(plan.anchors).toEqual([{ slideId: 20, page: 1 }]);
    expect(plan.replace.map((r) => r.slideId)).toEqual([1, 2]);
    expect(plan.insert).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.order).toBeNull();
  });

  it('verknüpft eine noch freie interaktive Folie über die Kennung im Platzhalter', () => {
    const slides = [img(1, 'Start', 'p1'), poll(20), img(2, 'Ende', 'p2')];
    const plan = planSync(slides, [page('p1', 'Start'), page('p2', 'Ende'), marker(20)]);
    expect(plan.anchors).toEqual([{ slideId: 20, page: 2 }]);
    expect(plan.order).toEqual([1, 2, 20]);
  });

  it('übernimmt die Stelle eines verschobenen Platzhalters; nicht verknüpfte Folien wandern mit ihrer Vorgängerin', () => {
    const slides = [img(1, 'Start', 'p1'), anchored(20), poll(30), img(2, 'Mitte', 'p2'), img(3, 'Ende', 'p3')];
    const plan = planSync(slides, [page('p1', 'Start'), page('p2', 'Mitte'), page('p3', 'Ende'), marker(20)]);
    expect(plan.order).toEqual([1, 2, 3, 20, 30]);
  });

  it('entfernt die Folie eines gelöschten Platzhalters, aber nie interaktive Folien ohne Platzhalter', () => {
    const slides = [img(1, 'Start', 'p1'), anchored(20), poll(30), img(2, 'Ende', 'p2')];
    const plan = planSync(slides, [page('p1', 'Start'), page('p2', 'Ende')]);
    expect(plan.remove).toEqual([20]);
    expect(plan.unmatched).toEqual([]);
  });

  it('lässt Platzhalter bei der ersten Verknüpfung aus der Zählung und paart nie über ihre Überschrift', () => {
    const slides = [img(1, 'Start'), poll(20), img(2, 'Abstimmung: Wie geht es?')];
    const plan = planSync(slides, [page('a', 'Start'), marker(20), page('b', 'Anderer Titel')]);
    expect(plan.replace).toEqual([
      { slideId: 1, page: 0 },
      { slideId: 2, page: 2 },
    ]);
    expect(plan.anchors).toEqual([{ slideId: 20, page: 1 }]);
  });

  it('verknüpft einen doppelten Platzhalter nur einmal und legt keine Bildfolie dafür an', () => {
    const slides = [img(1, 'Start', 'p1'), anchored(20)];
    const plan = planSync(slides, [page('p1', 'Start'), marker(20, 'k1'), marker(20, 'k2')]);
    expect(plan.anchors).toEqual([{ slideId: 20, page: 1 }]);
    expect(plan.orphans).toEqual([2]);
    expect(plan.insert).toEqual([]);
  });

  it('übergeht Platzhalter unbekannter Folien und solche mit der Kennung einer Bildfolie', () => {
    const slides = [img(1, 'Start', 'p1'), img(2, 'Ende', 'p2')];
    const plan = planSync(slides, [page('p1', 'Start'), marker(99), marker(2, 'p2')]);
    expect(plan.orphans).toEqual([1, 2]);
    expect(plan.insert).toEqual([]);
    expect(plan.replace).toEqual([{ slideId: 1, page: 0 }]);
    expect(plan.remove).toEqual([2]);
  });

  it('hält einen Abgleich, bei dem nur ein Platzhalter passt, nicht für fremd (er beweist die Herkunft)', () => {
    const slides = [anchored(20), img(1, 'Start', 'p1')];
    const plan = planSync(slides, [marker(20), page('x1', 'Neu')]);
    expect(plan.foreign).toBe(false);
  });
});

describe('Bildfolie beim Abgleich übernehmen', () => {
  const A_OLD = 'a'.repeat(32);
  const A_NEW = 'b'.repeat(32);
  const S_OLD = 'c'.repeat(32);
  const S_NEW = 'd'.repeat(32);
  const region = { x: 0.1, y: 0.1, w: 0.2, h: 0.2, step: 0, at: 0, dur: 500, effect: 'fade' as const, fill: '#ffffff' };
  const old = {
    asset: A_OLD,
    width: 1920,
    height: 1080,
    title: 'Agenda',
    builds: { enabled: true, steps: 0, regions: [region], fitted: true, startImage: S_OLD },
  };
  const next = { ...old, asset: A_NEW, builds: { ...old.builds, startImage: S_NEW } };

  it('lässt eine unveränderte Seite unangetastet, auch mit neu hochgeladenem Bild', () => {
    expect(syncedImageConfig(old, next, true)).toBeNull();
  });

  it('übernimmt neue Animationen einer unveränderten Seite, behält aber ihr Bild', () => {
    const builds = { ...next.builds, regions: [region, { ...region, at: 500 }] };
    const config = syncedImageConfig(old, { ...next, builds }, true);
    expect(config?.asset).toBe(A_OLD);
    expect(config?.builds?.startImage).toBe(S_OLD);
    expect(config?.builds?.regions).toHaveLength(2);
  });

  it('nimmt das neue Startbild, wenn es vorher keins gab', () => {
    const { startImage: _, ...withoutStart } = old.builds;
    const config = syncedImageConfig({ ...old, builds: withoutStart }, next, true);
    expect(config?.builds?.startImage).toBe(S_NEW);
  });

  it('entfernt Animationen, die es nicht mehr gibt', () => {
    const config = syncedImageConfig(old, { ...next, builds: undefined }, true);
    expect(config).not.toBeNull();
    expect(config?.builds).toBeUndefined();
  });

  it('nimmt bei geänderter Seite das neue Bild', () => {
    const config = syncedImageConfig(old, next, false);
    expect(config?.asset).toBe(A_NEW);
    expect(config?.builds?.startImage).toBe(S_NEW);
  });

  it('übernimmt einen neuen Titel, ohne das Bild zu tauschen', () => {
    const config = syncedImageConfig({ ...old, title: 'Alt' }, { ...next, title: 'Neu' }, true);
    expect(config?.title).toBe('Neu');
    expect(config?.asset).toBe(A_OLD);
  });
});

/**
 * Eigene Animationen (nicht aus der Quelle, z. B. per API gesetzt) dürfen beim Abgleich
 * nicht still verschwinden. Was schiefgehen kann:
 *  - eine unveränderte Seite verliert sie bei „Jetzt abgleichen“, weil die Quelle keine liefert
 *  - eine geänderte Seite verliert sie ohne Hinweis
 *  - die Quelle bringt eigene Animationen mit und beide werden vermischt
 *  - ältere Folien ohne Herkunft verhalten sich plötzlich anders (Animation aus Google entfernt → bleibt stehen)
 *  - Ein-/Ausschalten oder „Animationen nachbessern“ machen Animationen aus der Quelle zu eigenen
 */
describe('Herkunft der Animationen', () => {
  const region = { x: 0.1, y: 0.1, w: 0.2, h: 0.2, step: 1, at: 0, dur: 500, effect: 'fade' as const, fill: '#ffffff' };
  const builds = { enabled: true, steps: 1, regions: [region], fitted: true };
  const base = { asset: 'a'.repeat(32), width: 1920, height: 1080, title: 'Agenda' };

  it('neue Animationen auf einer Folie ohne welche sind eigene', () => {
    expect(markBuildsOrigin(base, { ...base, builds }).builds?.origin).toBe('manual');
  });

  it('geänderte Schritte oder Bereiche machen sie zu eigenen', () => {
    const next = { ...base, builds: { ...builds, steps: 2, regions: [region, { ...region, step: 2 }] } };
    expect(markBuildsOrigin({ ...base, builds }, next).builds?.origin).toBe('manual');
  });

  it('Ein-/Ausschalten und Nachmessen der Bereiche ändern die Herkunft nicht', () => {
    const old = { ...base, builds: { ...builds, fitted: false } };
    expect(markBuildsOrigin(old, { ...base, builds: { ...builds, fitted: false, enabled: false } }).builds?.origin).toBeUndefined();
    const refit = { ...base, builds: { ...builds, regions: [{ ...region, x: 0.12, w: 0.21 }], fitted: true } };
    expect(markBuildsOrigin(old, refit).builds?.origin).toBeUndefined();
  });

  it('eigene bleiben eigene, auch wenn der Client das Feld nicht mitschickt', () => {
    const old = { ...base, builds: { ...builds, origin: 'manual' as const } };
    expect(markBuildsOrigin(old, { ...base, builds: { ...builds, enabled: false } }).builds?.origin).toBe('manual');
  });

  describe('beim Abgleich', () => {
    const manual = { ...base, builds: { ...builds, origin: 'manual' as const } };
    const fromSource = { ...base, asset: 'b'.repeat(32), builds: undefined };

    it('unveränderte Seite ohne Animation in der Quelle: eigene bleiben, nichts zu schreiben', () => {
      expect(syncedImageConfig(manual, fromSource, true)).toBeNull();
      expect(manualBuildsOutcome(manual, fromSource, true)).toBeNull();
    });

    it('geänderte Seite ohne Animation in der Quelle: eigene bleiben, neu zu messen und zu prüfen', () => {
      const config = syncedImageConfig(manual, fromSource, false);
      expect(config?.asset).toBe('b'.repeat(32));
      expect(config?.builds).toMatchObject({ origin: 'manual', steps: 1, regions: [region], fitted: false });
      expect(manualBuildsOutcome(manual, fromSource, false)).toBe('review');
    });

    it('bringt die Quelle eigene Animationen mit, gewinnt sie – und das wird gemeldet', () => {
      const next = { ...fromSource, builds: { enabled: true, steps: 3, regions: [region, region, region], fitted: true } };
      const config = syncedImageConfig(manual, next, true);
      expect(config?.builds?.steps).toBe(3);
      expect(config?.builds?.origin).toBeUndefined();
      expect(manualBuildsOutcome(manual, next, true)).toBe('replaced');
    });

    it('Folien ohne Herkunft (Bestand) verhalten sich wie bisher: ohne Animation in der Quelle sind sie weg', () => {
      const legacy = { ...base, builds };
      expect(syncedImageConfig(legacy, fromSource, true)?.builds).toBeUndefined();
      expect(manualBuildsOutcome(legacy, fromSource, true)).toBeNull();
    });
  });
});

/**
 * Google exportiert die Kennung einer Folie verlässlich nur an der Notizseite („<ID>:notes“).
 * Die Formen auf der Folie tragen bei neueren Folien (IDs wie „h6741…_0_0“) nur die Position
 * („p13“, „p14“ …) – ältere Verknüpfungen haben genau diese gespeichert.
 *
 * Was schiefgehen kann:
 *  - eine Folie wird vorn eingefügt, alle dahinter bekommen eine neue Positions-Kennung → sie werden
 *    gelöscht und neu angelegt (Ergebnisse, Animationen und Notizen der TakePart-Folien wären weg)
 *  - beim Umzug auf die echten IDs gilt die Präsentation als „fremd“ (keine Kennung passt) → Abbruch
 *  - eine echte Kennung einer in Google gelöschten Folie wird für veraltet gehalten → Folie bleibt stehen
 *  - PowerPoint- oder Platzhalter-Kennungen werden angefasst
 */
describe('veraltete Positions-Kennungen aus Google', () => {
  it('vergisst gespeicherte Positions-Kennungen, die im Export nicht mehr vorkommen', () => {
    expect(usableSourceKey('p13', ['p', 'h6741427f7713a486_0_0'])).toBeNull();
    expect(usableSourceKey('p14', ['p', 'h6741427f7713a486_0_0'])).toBeNull();
  });

  it('behält echte Kennungen – auch wenn die Folie in Google gelöscht wurde', () => {
    expect(usableSourceKey('g2f1c_0_5', ['p'])).toBe('g2f1c_0_5');
    expect(usableSourceKey('h6741427f7713a486_0_0', ['p'])).toBe('h6741427f7713a486_0_0');
    expect(usableSourceKey('p13', ['p13', 'p14'])).toBe('p13');
  });

  it('lässt PowerPoint- und Platzhalter-Kennungen in Ruhe', () => {
    expect(usableSourceKey('ppt:256:1234', [])).toBe('ppt:256:1234');
    expect(usableSourceKey('tp:12', [])).toBe('tp:12');
    expect(usableSourceKey(null, ['p'])).toBeNull();
  });

  it('zieht eine alte Verknüpfung ohne Löschen auf die echten IDs um – auch mit neuer Folie davor', () => {
    const slides: SyncSlide[] = [
      { id: 1, type: 'image', title: 'Willkommen', sourceKey: 'p13' },
      { id: 2, type: 'image', title: 'Agenda', sourceKey: 'p14' },
    ];
    const pages: SyncPage[] = [
      { key: 'p', title: 'Willkommen' },
      { key: 'g9_0_1', title: 'Neu' },
      { key: 'h6741427f7713a486_0_0', title: 'Agenda' },
    ];
    const keys = pages.map((p) => p.key);
    const plan = planSync(
      slides.map((s) => ({ ...s, sourceKey: usableSourceKey(s.sourceKey, keys) })),
      pages,
    );
    expect(plan.foreign).toBe(false);
    expect(plan.remove).toEqual([]);
    expect(plan.replace).toEqual([
      { slideId: 1, page: 0 },
      { slideId: 2, page: 2 },
    ]);
    expect(plan.insert.map((i) => i.page)).toEqual([1]);
  });
});
