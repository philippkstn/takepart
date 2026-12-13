/**
 * Abgleich mit einer verknüpften Quelle (Google Slides oder PowerPoint-Datei): ordnet
 * die Seiten des aktuellen Exports den vorhandenen Bildfolien zu.
 *
 *  1. Über die Kennung der Seite (`source_key`), unabhängig von der Reihenfolge –
 *     umsortierte Seiten behalten ihre Folie (und damit Notizen und Ergebnisse).
 *  2. Hat noch keine Folie eine Kennung (erste Verknüpfung eines früheren PDF-Imports)
 *     und stimmt die Anzahl, der Reihe nach.
 *  3. Sonst über die Überschriften (längste gemeinsame Folge, leere zählen nie).
 *
 * Umsortierte Seiten verschieben ihre Folie samt der Folien dahinter (`order`).
 *
 * Nicht zugeordnete Seiten werden eingefügt – vor der Folie der nächsten
 * zugeordneten Seite (eine Abstimmung hinter der vorigen Folie bleibt dort),
 * am Ende hinter der letzten zugeordneten. Entfernt werden nur Folien mit
 * Google-Kennung, deren Seite es nicht mehr gibt; Bildfolien ohne Kennung bleiben.
 */

import { sameValue } from './editing.ts';
import { parseConfig, type BuildsConfig, type SlideConfigs } from './slides.ts';

export interface SyncSlide {
  id: number;
  type: string;
  title: string;
  sourceKey: string | null;
}

export interface SyncPage {
  /** Google-Kennung der Seite (aus der PPTX), falls erkennbar */
  key: string | null;
  title: string;
  /**
   * Platzhalter einer TakePart-Folie (aus dem Add-in eingefügt): deren ID. Die Seite wird nie
   * ein Bild, sondern bestimmt die Stelle dieser Folie (`anchors`).
   */
  anchor?: number | null;
}

/**
 * `source_key` einer interaktiven Folie mit Platzhalter in der Quelle – merkt, dass sie dort
 * steht: Fehlt der Platzhalter beim nächsten Abgleich, wurde er gelöscht (→ `remove`).
 * Zugeordnet wird über die ID im Platzhalter, nicht über diesen Schlüssel.
 */
export const anchorKey = (slideId: number) => `tp:${slideId}`;

/**
 * Gespeicherte Google-Kennung, sofern noch brauchbar. Ältere Abgleiche lasen die Kennung aus den
 * Formnamen der Folie – dort steht bei neueren Google-Folien nur die Position („p13“), die sich beim
 * Einfügen davor verschiebt. Kommt so eine Kennung im aktuellen Export nicht mehr vor, gilt die
 * Folie als noch nicht verknüpft (Zuordnung dann der Reihe nach bzw. über die Überschrift) und
 * bekommt ihre echte Kennung. Echte Kennungen bleiben – fehlen sie, wurde die Folie gelöscht.
 */
export function usableSourceKey(stored: string | null | undefined, pageKeys: readonly (string | null)[]): string | null {
  if (!stored) return null;
  if (/^p\d+$/.test(stored) && !pageKeys.includes(stored)) return null;
  return stored;
}
export const isAnchorKey = (key: string | null | undefined): boolean => !!key?.startsWith('tp:');

export type SyncInsert = { page: number } & ({ before: number } | { after: number } | { end: true });

export interface SyncPlan {
  /** Bild der Folie durch die Seite ersetzen (in Folienreihenfolge) */
  replace: { slideId: number; page: number }[];
  /** Neue Bildfolien (in Seitenreihenfolge) */
  insert: SyncInsert[];
  /** In Google gelöschte Seiten */
  remove: number[];
  /** Bildfolien ohne Kennung, die keiner Seite entsprechen – bleiben unverändert */
  unmatched: number[];
  /**
   * Es gibt verknüpfte Folien, aber keine einzige Kennung der Seiten passt: vermutlich
   * eine andere Präsentation (z. B. falsche PowerPoint-Datei). Dann nicht anwenden.
   */
  foreign: boolean;
  /**
   * Neue Reihenfolge aller vorhandenen Folien, wenn die Quelle umsortiert wurde (sonst `null`):
   * Jede zugeordnete Bildfolie wandert mit den Folien dahinter bis zur nächsten zugeordneten
   * (Abstimmungen, eigene Bilder, zu entfernende); Folien vor der ersten bleiben vorn.
   * Einfügen (`insert`) bezieht sich auf diese neue Reihenfolge.
   */
  order: number[] | null;
  /** Platzhalter-Seiten → ihre (interaktive) Folie: kein Bild, nur Stelle und Sichtbarkeit */
  anchors: { slideId: number; page: number }[];
  /** Platzhalter ohne passende Folie (gelöscht, andere Präsentation, doppelt) – übergangen */
  orphans: number[];
}

const norm = (title: string) => title.trim().toLowerCase().replace(/\s+/g, ' ');

/** Längste gemeinsame Folge; liefert Paare [a-Index, b-Index] */
export function lcs<A, B>(a: A[], b: B[], eq: (x: A, y: B) => boolean): [number, number][] {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => Array.from<number>({ length: m + 1 }).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = eq(a[i]!, b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!)) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! > dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

export function planSync(slides: SyncSlide[], pages: SyncPage[]): SyncPlan {
  const images = slides.filter((s) => s.type === 'image');
  /** Seite → Folie */
  const slideOfPage = new Map<number, number>();
  const matchedSlides = new Set<number>();
  const match = (page: number, slideId: number) => {
    slideOfPage.set(page, slideId);
    matchedSlides.add(slideId);
  };

  // 0. Platzhalter: über die ID der Folie, nur interaktive, jede nur einmal. Platzhalter-Seiten
  // sind nie Bilder – auch die übrigen (doppelt, fremd) zählen bei keiner weiteren Zuordnung mit.
  const interactive = new Set(slides.filter((s) => s.type !== 'image').map((s) => s.id));
  const anchoredSlides = slides.filter((s) => s.type !== 'image' && isAnchorKey(s.sourceKey));
  const anchors: SyncPlan['anchors'] = [];
  const orphans: number[] = [];
  for (const [i, p] of pages.entries()) {
    if (p.anchor === undefined || p.anchor === null) continue;
    if (interactive.has(p.anchor) && !matchedSlides.has(p.anchor)) {
      match(i, p.anchor);
      anchors.push({ slideId: p.anchor, page: i });
    } else orphans.push(i);
  }
  const markerPage = (i: number) => pages[i]?.anchor !== undefined && pages[i]?.anchor !== null;

  // 1. Kennungen
  const byKey = new Map<string, number>();
  for (const s of images) if (s.sourceKey && !byKey.has(s.sourceKey)) byKey.set(s.sourceKey, s.id);
  for (const [i, p] of pages.entries()) {
    if (markerPage(i)) continue;
    const sid = p.key ? byKey.get(p.key) : undefined;
    if (sid !== undefined && !matchedSlides.has(sid)) match(i, sid);
  }

  // Ein passender Platzhalter beweist die Herkunft genauso wie eine passende Kennung
  const foreign = byKey.size + anchoredSlides.length > 0 && matchedSlides.size === 0 && pages.length > 0;

  const freeSlides = images.filter((s) => !s.sourceKey && !matchedSlides.has(s.id));
  const freePages = pages.map((p, i) => ({ ...p, index: i })).filter((p) => !slideOfPage.has(p.index) && !markerPage(p.index));
  if (images.every((s) => !s.sourceKey) && freeSlides.length === freePages.length && freeSlides.length > 0) {
    // 2. Erste Verknüpfung, gleiche Anzahl: der Reihe nach
    for (const [k, s] of freeSlides.entries()) match(freePages[k]!.index, s.id);
  } else {
    // 3. Überschriften
    for (const [si, pi] of lcs(freeSlides, freePages, (s, p) => norm(s.title) !== '' && norm(s.title) === norm(p.title))) {
      match(freePages[pi]!.index, freeSlides[si]!.id);
    }
  }

  const replace = images.flatMap((s) => {
    const page = [...slideOfPage.entries()].find(([, sid]) => sid === s.id)?.[0];
    return page === undefined ? [] : [{ slideId: s.id, page }];
  });

  const insert: SyncInsert[] = [];
  for (let i = 0; i < pages.length; i++) {
    if (slideOfPage.has(i) || markerPage(i)) continue;
    let next: number | undefined;
    for (let k = i + 1; k < pages.length && next === undefined; k++) next = slideOfPage.get(k);
    if (next !== undefined) {
      insert.push({ page: i, before: next });
      continue;
    }
    let prev: number | undefined;
    for (let k = i - 1; k >= 0 && prev === undefined; k--) prev = slideOfPage.get(k);
    insert.push(prev !== undefined ? { page: i, after: prev } : { page: i, end: true });
  }

  // Blöcke: jede zugeordnete Bildfolie mit allem bis zur nächsten; davor der Vorspann
  const pageOfSlide = new Map([...slideOfPage.entries()].map(([pg, sid]) => [sid, pg]));
  const lead: number[] = [];
  const blocks: { page: number; ids: number[] }[] = [];
  for (const s of slides) {
    const pg = pageOfSlide.get(s.id);
    if (pg !== undefined) blocks.push({ page: pg, ids: [s.id] });
    else (blocks.at(-1)?.ids ?? lead).push(s.id);
  }
  const sorted = [...blocks].sort((a, b) => a.page - b.page);
  const order = sorted.some((b, i) => b !== blocks[i]) ? [...lead, ...sorted.flatMap((b) => b.ids)] : null;

  return {
    replace,
    insert,
    // In der Quelle gelöscht: verknüpfte Bildfolien und interaktive Folien, deren Platzhalter fehlt
    remove: slides
      .filter((s) => (s.type === 'image' ? !!s.sourceKey : isAnchorKey(s.sourceKey)) && !matchedSlides.has(s.id))
      .map((s) => s.id),
    unmatched: images.filter((s) => !s.sourceKey && !matchedSlides.has(s.id)).map((s) => s.id),
    foreign,
    order,
    anchors,
    orphans,
  };
}

/** Was der Abgleich für eine Seite neu eingelesen hat */
export interface SyncedImage {
  asset: string;
  width: number;
  height: number;
  title: string;
  builds?: BuildsConfig;
}

/**
 * Neue Konfiguration einer Bildfolie beim Abgleich – `null`, wenn sich nichts
 * ändert (dann bleibt die Folie unangetastet: keine Änderung im Versionsverlauf,
 * kein Hinweis an andere Editoren).
 *
 * `samePage`: Die Seite ist bytegleich (gleiche Prüfsumme aus Bild und Notizen).
 * „Jetzt abgleichen“ liest auch solche Seiten neu ein und lädt ihr Bild neu hoch –
 * mit neuer Kennung, aber gleichem Inhalt. Dann bleiben Folienbild und Startbild
 * der Folie; übernommen wird nur, was sich wirklich geändert hat (z. B.
 * Animationen nach einer Verbesserung des Imports).
 */
export function syncedImageConfig(old: Record<string, unknown>, next: SyncedImage, samePage: boolean): SlideConfigs['image'] | null {
  const before = old as Partial<SlideConfigs['image']>;
  const keepStart = samePage && next.builds?.startImage && before.builds?.startImage;
  // Eigene Animationen (nicht aus der Quelle) bleiben, solange die Quelle keine liefert; auf einem
  // geänderten Bild neu zu messen („Animationen nachbessern“), ein altes Startbild passt nicht mehr
  const manual = before.builds?.origin === 'manual' && !next.builds ? before.builds : null;
  const keptManual = manual && (samePage ? manual : onNewImage(manual));
  const builds = keptManual ?? (next.builds && keepStart ? { ...next.builds, startImage: before.builds!.startImage } : next.builds);
  const { builds: _, ...rest } = old;
  const config = parseConfig('image', {
    ...rest,
    ...(samePage ? {} : { asset: next.asset, width: next.width, height: next.height }),
    title: next.title.trim().slice(0, 200),
    ...(builds ? { builds } : {}),
  });
  if (!samePage) return config;
  let current: SlideConfigs['image'] | null = null;
  try {
    current = parseConfig('image', old);
  } catch {
    return config;
  }
  return sameValue(current, config) ? null : config;
}

/**
 * Was der Abgleich mit eigenen Animationen (`origin: 'manual'`) einer Folie macht – für die
 * Meldung nach dem Abgleich: `review` = behalten, aber das Bild ist neu (Bereiche prüfen),
 * `replaced` = die Quelle bringt eigene Animationen mit und ersetzt sie, `null` = nichts zu melden.
 */
export function manualBuildsOutcome(old: Record<string, unknown>, next: SyncedImage, samePage: boolean): 'review' | 'replaced' | null {
  if ((old as Partial<SlideConfigs['image']>).builds?.origin !== 'manual') return null;
  if (next.builds) return 'replaced';
  return samePage ? null : 'review';
}

/**
 * Eigene Animationen auf ein neues Folienbild übertragen (Abgleich, „Folienbilder aktualisieren“):
 * Bereiche bleiben, sind aber neu zu messen („Animationen nachbessern“); das alte Startbild passt nicht mehr.
 */
export function onNewImage(builds: BuildsConfig): BuildsConfig {
  const { startImage: _, ...rest } = builds;
  return { ...rest, fitted: false };
}

type WithBuilds = { builds?: Partial<BuildsConfig> | null };
/** Bereiche und Schritte ohne Lage – was eine Animation ausmacht (Nachmessen ändert nur die Lage) */
const buildShape = (b: Partial<BuildsConfig>) =>
  JSON.stringify({ steps: b.steps, regions: (b.regions ?? []).map(({ x: _x, y: _y, w: _w, h: _h, ...r }) => r) });

/**
 * Herkunft beim Bearbeiten einer Bildfolie (`PATCH`): Neue oder anders aufgebaute Animationen
 * sind eigene (`manual`), eigene bleiben eigene. Ein-/Ausschalten und „Animationen nachbessern“
 * (nur die Lage ändert sich) lassen die Herkunft, wie sie ist. Eine ausdrücklich gesetzte gilt.
 */
export function markBuildsOrigin<C extends object>(old: object, next: C): C & WithBuilds {
  const nb = (next as WithBuilds).builds;
  if (!nb || nb.origin) return next;
  const ob = (old as WithBuilds).builds;
  if (ob?.origin === 'manual' || !ob || buildShape(ob) !== buildShape(nb)) return { ...next, builds: { ...nb, origin: 'manual' } };
  return next;
}
