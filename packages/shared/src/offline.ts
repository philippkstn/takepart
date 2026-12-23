import { edgeSlide, stepSlide } from './skipped.ts';
import type { Slide } from './slides.ts';
import type { DisplayView, HostCommand, HostView, PostView } from './state.ts';

/**
 * Offline-Modus: Fällt mitten im Vortrag das Netz aus, blättert das Steuerpult im Browser
 * weiter und schickt die Ansicht direkt an das Beamer-Fenster (`lib/offlineControl.ts`).
 * Offline gilt nur die Position (Folie + Animationsschritt) und das Schwarz-/Weißbild; alles,
 * was das Betreten einer Folie sonst auslöst (Countdown, Pause, Freigaben), holt der Server
 * bei der Übernahme (`resume`) nach.
 */

export interface Position {
  slideId: number | null;
  build: number;
}

/** Was das Blättern über die Präsentation wissen muss */
export interface NavDeck {
  ids: number[];
  /** Animationsschritte je Folie (fehlt = keine) */
  steps: ReadonlyMap<number, number>;
  skipped: ReadonlySet<number>;
}

export type NavCommand = Extract<HostCommand, { action: 'goto' | 'step' | 'jump' | 'blank' }>;
export const isNavCommand = (cmd: HostCommand): cmd is NavCommand =>
  cmd.action === 'goto' || cmd.action === 'step' || cmd.action === 'jump' || cmd.action === 'blank';

/**
 * Ziel eines Blätterbefehls – für Server (`applyCommand`) und Offline-Modus dieselbe Regel.
 * Wie in PowerPoint: erst die Animationen der Folie, dann die nächste Folie; zurück erst
 * Animationen zurücknehmen, dann die vorige Folie im Endzustand. `null` = nichts ändert sich.
 */
export function navigate(at: Position, cmd: Exclude<NavCommand, { action: 'blank' }>, deck: NavDeck): Position | null {
  switch (cmd.action) {
    case 'goto':
      return deck.ids.includes(cmd.slideId) ? { slideId: cmd.slideId, build: 0 } : null;
    case 'jump': {
      // Pos1/Ende: erste/letzte sichtbare Folie; eine eingetippte Nummer gilt genau (auch ausgeblendet)
      const target = cmd.edge
        ? edgeSlide(deck.ids, cmd.index === -1 ? 'last' : 'first', deck.skipped)
        : ((cmd.index === -1 ? deck.ids.at(-1) : deck.ids[Math.min(cmd.index, deck.ids.length - 1)]) ?? null);
      return target === null ? null : { slideId: target, build: 0 };
    }
    case 'step': {
      const steps = at.slideId === null ? 0 : (deck.steps.get(at.slideId) ?? 0);
      if (at.slideId !== null && cmd.delta === 1 && at.build < steps) return { ...at, build: at.build + 1 };
      if (at.slideId !== null && cmd.delta === -1 && at.build > 0) return { ...at, build: at.build - 1 };
      const next = stepSlide(deck.ids, at.slideId, cmd.delta, deck.skipped);
      if (next === null || next === at.slideId) return null;
      return { slideId: next, build: cmd.delta === -1 ? (deck.steps.get(next) ?? 0) : 0 };
    }
  }
}

const samePosition = (a: Position, b: Position) => a.slideId === b.slideId && a.build === b.build;

/** Weg während des Ausfalls: der Ausgangspunkt und jede besuchte Position (je einmal) */
export class OfflinePath {
  at: Position;
  readonly seen: Position[];
  /** `seen`: bisheriger Weg, wenn die Seite im Ausfall neu geladen wurde */
  constructor(start: Position, seen: readonly Position[] = []) {
    this.at = start;
    this.seen = [...seen];
    this.remember(start);
  }
  visit(at: Position) {
    this.at = at;
    this.remember(at);
  }
  /** Position, an der der Server stehen darf, ohne dass jemand anderes gesteuert hat */
  remember(at: Position) {
    if (!this.seen.some((p) => samePosition(p, at))) this.seen.push(at);
  }
  get moved(): boolean {
    return this.seen.length > 1;
  }
}

/**
 * Darf der Server die Offline-Position übernehmen? Nur, wenn er selbst noch auf einer Position
 * dieses Weges steht (auch auf einer späteren – dann ging nur seine Antwort verloren). Sonst hat
 * inzwischen jemand anderes gesteuert, und dessen Stand gilt.
 */
export function resumeDecision(server: Position, seen: readonly Position[]): 'apply' | 'keep' {
  return seen.some((p) => samePosition(p, server)) ? 'apply' : 'keep';
}

/** Laufende Nummer eines Blätterbefehls je Browser-Tab */
export interface NavStamp {
  tab: string;
  n: number;
}

/**
 * Im Funkloch hängengebliebene Befehle kommen oft doch noch an, wenn das Netz zurück ist. Alles
 * aus demselben Tab bis zur Übernahme steckt schon in der übernommenen Position.
 */
export const isLate = (resumed: NavStamp | undefined, sent: NavStamp | undefined): boolean =>
  !!resumed && !!sent && resumed.tab === sent.tab && sent.n <= resumed.n;

/** `GET /api/runs/:id/offline`: alles, was das Steuerpult für einen Ausfall im Browser vorhält */
export interface OfflineDeck {
  slides: OfflineSlide[];
}
export interface OfflineSlide {
  /** Vollständige Folie – nur fürs Steuerpult */
  slide: Slide;
  notes: string;
  steps: number;
  skipped: boolean;
  /** Beamer-Ansicht ohne Antworten, vom Server gebaut (ohne Quizlösung, anonym falls eingestellt) */
  display: DisplayView;
}

/**
 * `GET /api/presentations/:id/offline`: Vorrat einer Präsentation ohne Durchführung – damit lässt sie sich
 * ganz ohne Netz öffnen und starten (`apps/web/src/lib/offlineStore.ts`).
 */
export interface OfflinePack {
  presentationId: number;
  title: string;
  /** Stand der Präsentation, wie in der Liste */
  updatedAt: string;
  /** Steuerpult wie frisch gestartet, ohne Durchführung (`run.id` 0, kein Code) */
  view: HostView;
  deck: OfflineDeck;
}

/** Merkzettel im Browser: wo eine Durchführung steht – für den Start ohne Netz und fürs Neuladen im Ausfall */
export interface OfflineNote {
  presentationId: number;
  rehearsal: boolean;
  startedAt: number;
  /** Kennung des Starts: Der Server legt damit auch bei verlorener Antwort nur eine Durchführung an */
  key: string;
  /** Durchführung auf dem Server; `null` = ohne Netz gestartet, es gibt sie dort noch nicht */
  run: { id: number; code: string | null; displayToken: string } | null;
  at: Position;
  blank: HostView['blank'];
  seen: Position[];
}

export function newNote(pack: OfflinePack, start: { key: string; rehearsal: boolean; slideId?: number | null; now: number }): OfflineNote {
  const chosen = pack.deck.slides.some((s) => s.slide.id === start.slideId) ? start.slideId! : (pack.view.slide?.id ?? null);
  const at = { slideId: chosen, build: 0 };
  return {
    presentationId: pack.presentationId,
    rehearsal: start.rehearsal,
    startedAt: start.now,
    key: start.key,
    run: null,
    at,
    blank: null,
    seen: [at],
  };
}

/** Steuerpult ohne Server öffnen: Vorrat der Präsentation plus Merkzettel */
export function coldStart(pack: OfflinePack, note: OfflineNote, now: number): { view: HostView; at: Position; seen: Position[] } {
  const known = pack.deck.slides.some((s) => s.slide.id === note.at.slideId);
  const run = { ...pack.view.run, id: note.run?.id ?? 0, code: note.run?.code ?? null };
  return {
    view: {
      ...pack.view,
      run,
      serverTime: now,
      startedAt: note.startedAt,
      rehearsal: note.rehearsal,
      displayToken: note.run?.displayToken ?? '',
      display: { ...pack.view.display, run, serverTime: now },
    },
    // Folie inzwischen gelöscht: lieber die erste sichtbare als eine leere Bühne
    at: known ? note.at : { slideId: pack.view.slide?.id ?? null, build: 0 },
    seen: note.seen,
  };
}

export const navDeckOf = (deck: OfflineDeck): NavDeck => ({
  ids: deck.slides.map((s) => s.slide.id),
  steps: new Map(deck.slides.map((s) => [s.slide.id, s.steps])),
  skipped: new Set(deck.slides.filter((s) => s.skipped).map((s) => s.slide.id)),
});

/**
 * Steuerpult-Ansicht (samt Beamer-Vorschau in `display`) für eine Position ohne Server.
 * `last` = letzte Ansicht vom Server; `known` = letzte Live-Ansicht der Zielfolie mit ihren
 * Ergebnissen, falls sie in dieser Sitzung schon gezeigt wurde.
 */
export function offlineView(
  last: HostView,
  known: HostView | undefined,
  deck: OfflineDeck,
  at: Position,
  blank: HostView['blank'],
  moved: boolean,
): HostView {
  const index = deck.slides.findIndex((s) => s.slide.id === at.slideId);
  const entry = deck.slides[index];
  if (!entry) return { ...last, blank, display: { ...last.display, blank, offline: true } };
  const { slide } = entry;
  const same = last.slide?.id === slide.id;
  // Seit der letzten Ansicht wurde „Anonym“ umgeschaltet: gemerkte Beamer-Ansicht nicht mehr verwenden (Namen)
  const base = same ? last : known && !!known.display.anonymous === !!last.display.anonymous ? known : undefined;
  // Seitdem ausgeblendete Beiträge (Eingang) kommen auch aus der Erinnerung nicht zurück
  const hidden = new Set(
    last.inbox
      .flatMap((i) => i.posts)
      .filter((p) => p.status === 'hidden' || p.status === 'pending')
      .map((p) => p.id),
  );
  const visible = (posts: PostView[]) => (hidden.size > 0 ? posts.filter((p) => !hidden.has(p.id)) : posts);
  const from = base?.display ?? entry.display;
  const pause = moved ? null : last.pause;
  const nav = navDeckOf(deck);
  const nextId = stepSlide(nav.ids, slide.id, 1, nav.skipped);
  const next = nextId === slide.id ? undefined : deck.slides.find((s) => s.slide.id === nextId);
  const turns = last.display.turns && moved ? { ...last.display.turns, shown: false } : last.display.turns;

  const display: DisplayView = {
    ...from,
    offline: true,
    run: last.run,
    serverTime: last.serverTime,
    participants: last.display.participants,
    anonymous: last.display.anonymous,
    slideIndex: index,
    slideCount: deck.slides.length,
    buildStep: at.build,
    blank,
    posts: visible(from.posts),
    pause,
    countdown: last.countdown,
    showJoin: last.display.showJoin,
    turns,
    callback: last.display.callback,
    rejoin: false,
    preload: [],
    // Einblendungen beendet jeder Folienwechsel
    ...(moved && { spotlight: null, spotlightQuestion: false, leaderboard: null, picked: null }),
  };
  return {
    ...last,
    ...base,
    // Durchführungsweit gilt immer der letzte Stand, nicht der gemerkte der Folie
    run: last.run,
    serverTime: last.serverTime,
    participants: last.participants,
    leaderboard: last.leaderboard,
    slides: last.slides,
    presence: last.presence,
    displays: last.displays,
    signals: last.signals,
    picker: last.picker,
    turnsHost: moved ? { ...last.turnsHost, shown: false } : last.turnsHost,
    turns,
    inbox: last.inbox,
    downloads: last.downloads,
    callback: last.callback,
    countdown: last.countdown,
    showJoin: last.showJoin,
    startedAt: last.startedAt,
    handoutUrl: last.handoutUrl,
    displayToken: last.displayToken,
    rejoin: false,
    rejoinHint: last.rejoinHint,
    // Folie ohne gemerkte Ergebnisse: leer beginnen
    ...(!base && {
      answers: 0,
      locked: entry.display.locked,
      resultsVisible: entry.display.resultsVisible,
      results: entry.display.results,
      quiz: entry.display.quiz,
      sentence: entry.display.sentence,
      board: entry.display.board,
      teams: entry.display.teams,
      taskGroups: entry.display.taskGroups,
      taskProgress: entry.display.taskProgress,
      podium: entry.display.podium,
      taskOpen: null,
      taskHelp: null,
      posts: [],
    }),
    ...(moved && { spotlight: null, spotlightQuestion: false, picked: null }),
    slide,
    slideIndex: index,
    slideCount: deck.slides.length,
    buildStep: at.build,
    blank,
    pause,
    pauseStats: moved ? null : last.pauseStats,
    notes: entry.notes,
    nextSlide: next?.slide ?? null,
    state: {
      ...last.state,
      slideId: slide.id,
      build: { ...last.state.build, [slide.id]: at.build },
      blank,
      pause,
      ...(moved && { leaderboard: false, spotlight: null }),
    },
    display,
  };
}
