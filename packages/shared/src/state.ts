import { z } from 'zod';
import type { LeaderboardEntry, SlideResults } from './results.ts';
import type { MyPodium, PodiumView } from './podium.ts';
import type { JoinFaces } from './joinFaces.ts';
import { BOARD_KEY } from './board.ts';
import type { Callback } from './breakout.ts';
import type { DownloadItem, DownloadStats, PublicDownloadConfig, PublicTasksConfig } from './downloads.ts';
import type { TaskOpenPerson, TaskProgress } from './tasks.ts';
import type { TaskHelpEntry, TaskHelpStore } from './taskChecks.ts';
import { participantName } from './responses.ts';
import {
  BOARD_RIGHTS,
  type BoardConfig,
  type BoardMode,
  type BoardRights,
  type NameUse,
  type Slide,
  type SlideConfigs,
  type SlideType,
} from './slides.ts';
import type { WordCount } from './words.ts';
import {
  SIGNAL_KINDS,
  type PickerState,
  type PickerView,
  type PresenceView,
  type SignalKind,
  type SignalStore,
  type SignalsView,
  type TurnsState,
  type TurnsHostView,
  type TurnsDisplayView,
  type MyTurnView,
  TURN_SOURCES,
} from './moderation.ts';

/* ───────────────────────── Zustand einer Durchführung ───────────────────────── */

export interface QuizState {
  /** ready: Frage sichtbar, Abgabe noch zu · open: Timer läuft · closed: Zeit abgelaufen */
  phase: 'ready' | 'open' | 'closed';
  openedAt: number | null;
  closesAt: number | null;
  revealed: boolean;
}

export interface SentenceState {
  words: string[];
  round: number;
  /** Antworten der aktuellen Runde werden auf dem Beamer gezeigt */
  revealed: boolean;
  /** Satz ist beendet, es werden keine Wörter mehr gesammelt */
  done: boolean;
}

/**
 * Live-Zustand einer Durchführung. Liegt als JSON in `runs.state`, damit ein
 * Neustart des Servers (z. B. Deployment) mitten im Vortrag nichts verliert.
 */
export interface RunState {
  slideId: number | null;
  /** Freigegebene Datei-Folien (IDs): ihre Dateien stehen den Teilnehmenden oben unter „Dateien“ */
  downloads?: number[];
  /** Ergebnisse der aktuellen Folie auf dem Beamer zeigen */
  resultsVisible: boolean;
  /** Ein einzelner Beitrag (Post-ID), groß auf dem Beamer */
  spotlight: number | null;
  /** Folien, für die keine Antworten mehr angenommen werden */
  locked: number[];
  /** Rangliste statt Folie auf dem Beamer */
  leaderboard: boolean;
  /** Beitritts-Hinweis groß über die Folie legen */
  showJoin: boolean;
  /**
   * QR-Code in der Ecke bei Verbindungsabbrüchen nur für diese Durchführung an/aus
   * (Steuerpult); fehlt = Einstellung der Präsentation (`RejoinHint.enabled`)
   */
  rejoinHint?: boolean;
  /** Anonymer Beamer nur für diese Durchführung an/aus (Steuerpult); fehlt = Einstellung der Präsentation */
  anonymous?: boolean;
  quiz: Record<string, QuizState>;
  sentence: Record<string, SentenceState>;
  /** Start des Vortrags-Timers (ms); fehlt er, gilt der Start der Durchführung */
  timerStartedAt?: number | null;
  /** Aufgedeckter Animationsschritt je Folie (0 = Startzustand) */
  build?: Record<string, number>;
  /** Schwarz- oder Weißbild auf dem Beamer (wie „B“/„W“ in PowerPoint) */
  blank?: 'black' | 'white' | null;
  /** Countdown für Arbeitsphasen und Pausen – auf Beamer und Handys */
  countdown?: Countdown | null;
  /** Live geänderte Rechte der Teilnehmenden je Kartenwand-Folie (sonst gilt die Folie) */
  boardRights?: Record<string, BoardRights>;
  /** Gruppeneinteilung je „Gruppen bilden“-Folie: Teilnehmer-IDs je Gruppe */
  teams?: Record<string, number[][]>;
  /** Töpfe der letzten Einteilung je Folie – damit Nachzügler im richtigen Topf landen */
  teamPools?: Record<string, Record<string, number>>;
  /** Pausenmodus: Pausenansicht auf Beamer und Handys; jedes Blättern beendet ihn */
  pause?: Pause | null;
  /** Rückmeldungen der aktuellen Pause je Teilnehmer-ID (beim Start geleert) */
  pauseVotes?: Record<string, PauseVote>;
  /** Handzeichen der Teilnehmenden: Zeitpunkt je Art und Person (siehe moderation.ts) */
  signals?: SignalStore;
  /** Zufallsauswahl („Wer startet?“) */
  picker?: PickerState | null;
  /** Breakout: als fertig gemeldete Gruppen (Index in der Einteilung) je Sammel-Folie */
  teamDone?: Record<string, number[]>;
  /** Sammelruf „Alle zurück ins Plenum“ */
  callback?: Callback | null;
  /** Aufgaben-Folie: „Wir brauchen Hilfe“ je Folie und Gruppe/Person (siehe taskChecks.ts) */
  taskHelp?: TaskHelpStore;
  /** Rundruf: Nachricht der Moderation als Hinweis auf allen Handys */
  announcement?: Announcement | null;
  /** Reihum: feste Redereihenfolge für die ganze Durchführung */
  turns?: TurnsState | null;
  /** Automatischen Start von Countdown/Phasen beim Öffnen einer Folie für diese Durchführung abgeschaltet */
  autoCountdownOff?: boolean;
  /** Probelauf: simuliertes Publikum – Testteilnehmende antworten von selbst, zeitlich versetzt */
  sim?: SimState | null;
  /** Letzter ausgeführter Blätterbefehl (Tab + Nummer) – das Steuerpult erkennt daran, ob ein Schritt ohne Antwort ankam */
  nav?: { tab: string; n: number };
  /** Letzte Übernahme nach einem Netzausfall: ältere Befehle dieses Tabs kommen zu spät (`isLate` in offline.ts) */
  resumed?: { tab: string; n: number };
  /** Kennung des Starts (Browser): Ging die Antwort verloren, erkennt der nächste Versuch seine Durchführung wieder */
  startKey?: string;
}

/**
 * Simuliertes Publikum im Probelauf. Wann wer antwortet, wird nie gespeichert, sondern
 * aus Folie, Runde und Person berechnet (`simDelay` in rehearsal.ts) – gezählt ab `at`,
 * dem Zeitpunkt, an dem die Folie bzw. Runde begann.
 */
export interface SimState {
  auto: boolean;
  slideId: number | null;
  round: number;
  /** Start der aktuellen Folie bzw. Runde (Serverzeit, ms) */
  at: number;
}

/** Rundruf der Moderation an alle Handys */
export interface Announcement {
  text: string;
  /** Zeitpunkt (Serverzeit, ms) – Kennung zum lokalen Schließen */
  at: number;
}
/** Danach erscheint ein Rundruf nicht mehr – auch nicht bei später Beitretenden (ohne Timer, gefiltert beim Lesen) */
export const ANNOUNCEMENT_MS = 30 * 60 * 1000;
export const ANNOUNCEMENT_MAX = 300;
export function activeAnnouncement(a: Announcement | null | undefined, now: number): Announcement | null {
  return a && now - a.at < ANNOUNCEMENT_MS ? a : null;
}

/** Laufende Pause – gleiche Form wie der Countdown (für Restzeit, Hinweise und Töne) */
export interface Pause extends Countdown {
  /** Energie-Frage auf den Handys stellen */
  question: boolean;
}

export interface PauseVote {
  /** Energie 1 (leer) … 5 (voll) */
  energy?: number;
  /** „Ich bin wieder da“ */
  ready?: boolean;
}

/** Rückmeldung während der Pause (`POST /api/p/pause`) – mindestens eins von beiden */
export const pauseVoteInput = z
  .object({
    energy: z.number().int().min(1).max(5).optional(),
    ready: z.boolean().optional(),
  })
  .refine((v) => v.energy !== undefined || v.ready !== undefined, 'Keine Angabe');

/** Rechte der Teilnehmenden auf einer Wand-Folie: live gesetzt oder aus der Folie */
export function boardRights(state: RunState, slide: { id: number; config: Pick<BoardConfig, 'rights'> }): BoardRights {
  return state.boardRights?.[slide.id] ?? slide.config.rights;
}

/** Moderationsbefehle, die Teilnehmende mit dem Recht „alle bearbeiten“ ausführen dürfen */
export const PARTICIPANT_BOARD_OPS = [
  'group-add',
  'group-rename',
  'group-delete',
  'group-move',
  'assign',
  'place',
  'card-add',
  'card-edit',
] as const;

export interface Countdown {
  /** Ende (Serverzeit, ms) */
  endsAt: number;
  /** Ursprüngliche Dauer in Sekunden – für den Fortschritt */
  seconds: number;
  /**
   * Phasenfolge (Summe = `seconds`). Die aktuelle Phase berechnen Clients aus
   * Startzeit (`endsAt - seconds`) und Dauern – siehe `currentPhase` in schedule.ts.
   */
  phases?: CountdownPhase[];
  /** Folie, deren Ablaufplan den Countdown gestartet hat (Hervorhebung der Unteraufgaben) */
  slideId?: number;
}

export interface CountdownPhase {
  label: string;
  seconds: number;
  /**
   * Ohne feste Zeit (Unteraufgabe mit 0 Minuten): Ist die Phase erreicht, bleibt sie aktuell,
   * bis die Moderation weiterschaltet (`skipPhase` trägt dann die verstrichene Zeit als Dauer
   * ein und nimmt das Kennzeichen weg). `seconds` ist bis dahin 0.
   */
  open?: boolean;
}

export function initialRunState(firstSlideId: number | null): RunState {
  return {
    slideId: firstSlideId,
    resultsVisible: true,
    spotlight: null,
    locked: [],
    leaderboard: false,
    showJoin: false,
    quiz: {},
    sentence: {},
  };
}

export function quizState(state: RunState, slideId: number): QuizState {
  return state.quiz[slideId] ?? { phase: 'ready', openedAt: null, closesAt: null, revealed: false };
}

export function sentenceState(state: RunState, slideId: number): SentenceState {
  return state.sentence[slideId] ?? { words: [], round: 1, revealed: false, done: false };
}

/* ───────────────────────── Steuerbefehle des Hosts ───────────────────────── */

const boardKey = z.string().regex(BOARD_KEY);
const groupName = z.string().trim().min(1, 'Bitte eine Überschrift angeben').max(120);
const cardText = z.string().trim().min(1, 'Bitte etwas eingeben').max(300, 'Höchstens 300 Zeichen');
const delta = z.union([z.literal(1), z.literal(-1)]);

/** Moderation einer Kartenwand: Gruppen, Einordnen, Karten ergänzen, Ergebnistabelle */
export const boardOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('group-add'), name: groupName, postIds: z.array(z.number().int()).max(100).default([]) }),
  z.object({ op: z.literal('group-rename'), groupId: z.number().int(), name: groupName }),
  z.object({ op: z.literal('group-delete'), groupId: z.number().int() }),
  z.object({ op: z.literal('group-move'), groupId: z.number().int(), delta }),
  /** Karte in eine Gruppe legen (null = zurück in die Ablage) */
  z.object({ op: z.literal('assign'), postId: z.number().int(), groupId: z.number().int().nullable() }),
  /** Eintrag in ein Feld legen (null = zurück in die Ablage) */
  z.object({
    op: z.literal('place'),
    key: boardKey,
    lane: z.number().int().min(0).max(3).nullable(),
    cell: z.number().int().min(0).max(7).nullable(),
  }),
  z.object({ op: z.literal('card-add'), text: cardText, groupId: z.number().int().nullable().default(null) }),
  z.object({ op: z.literal('card-edit'), postId: z.number().int(), text: cardText }),
  z.object({ op: z.literal('row-add'), key: boardKey }),
  z.object({ op: z.literal('row-remove'), key: boardKey }),
  z.object({ op: z.literal('row-move'), key: boardKey, delta }),
  /** Die N Einträge mit den meisten Punkten als Zeilen übernehmen */
  z.object({ op: z.literal('rows-top'), n: z.number().int().min(1).max(20) }),
  z.object({ op: z.literal('row-fields'), key: boardKey, fields: z.array(z.string().trim().max(300)).max(5) }),
  /** Einordnen: Kategorien eines Eintrags festlegen (leer = Festlegung aufheben, es zählen die Stimmen) */
  z.object({ op: z.literal('choose-set'), key: boardKey, choices: z.array(z.number().int().min(0).max(7)).max(8) }),
  /** Bewerten: Stufen eines Eintrags je Kriterium festlegen (null = keine Festlegung, es gilt die Quelle) */
  z.object({ op: z.literal('rate-set'), key: boardKey, values: z.array(z.number().int().min(0).max(6).nullable()).min(1).max(2) }),
]);
export type BoardOp = z.infer<typeof boardOp>;

export const hostCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('goto'), slideId: z.number().int() }),
  z.object({ action: z.literal('step'), delta: z.union([z.literal(1), z.literal(-1)]) }),
  /** Zu Folie Nummer `index` (0-basiert, -1 = letzte) – für Pos1/Ende und Nummer + Enter */
  // `edge`: Pos1/Ende – erste/letzte sichtbare Folie; ohne: genau diese Nummer (auch ausgeblendet)
  z.object({ action: z.literal('jump'), index: z.number().int().min(-1).max(10000), edge: z.boolean().optional() }),
  /**
   * Nach einem Netzausfall: offline erreichte Position übernehmen (`resumeDecision` in offline.ts).
   * `seen` = Ausgangspunkt und alle offline besuchten Positionen
   */
  z.object({
    action: z.literal('resume'),
    slideId: z.number().int(),
    build: z.number().int().min(0).max(10_000),
    blank: z.enum(['black', 'white']).nullable(),
    seen: z
      .array(z.object({ slideId: z.number().int().nullable(), build: z.number().int().min(0).max(10_000) }))
      .min(1)
      .max(20_000),
  }),
  /** Dateien einer Datei-Folie freigeben oder zurückziehen (schon geladene Links bleiben gültig) */
  z.object({ action: z.literal('downloads'), slideId: z.number().int(), released: z.boolean() }),
  /** PDF im Browser öffnen oder herunterladen (bleibt an der Datei der Folie, `opensInBrowser`) */
  z.object({
    action: z.literal('file-open'),
    slideId: z.number().int(),
    fileId: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
    open: z.boolean(),
  }),
  z.object({ action: z.literal('results'), visible: z.boolean() }),
  z.object({ action: z.literal('lock'), slideId: z.number().int(), locked: z.boolean() }),
  z.object({ action: z.literal('spotlight'), postId: z.number().int().nullable() }),
  z.object({ action: z.literal('join'), visible: z.boolean() }),
  z.object({ action: z.literal('rejoin-hint'), enabled: z.boolean() }),
  /** Anonymer Beamer für diese Durchführung an/aus (überschreibt die Einstellung der Präsentation) */
  z.object({ action: z.literal('anonymous'), enabled: z.boolean() }),
  z.object({ action: z.literal('leaderboard'), visible: z.boolean() }),
  z.object({ action: z.literal('quiz-start'), slideId: z.number().int() }),
  z.object({ action: z.literal('quiz-close'), slideId: z.number().int() }),
  z.object({ action: z.literal('quiz-reveal'), slideId: z.number().int() }),
  z.object({ action: z.literal('quiz-reset'), slideId: z.number().int() }),
  z.object({ action: z.literal('sentence-reveal'), slideId: z.number().int(), revealed: z.boolean() }),
  z.object({ action: z.literal('sentence-append'), slideId: z.number().int(), word: z.string().trim().min(1).max(60) }),
  z.object({ action: z.literal('sentence-undo'), slideId: z.number().int() }),
  z.object({ action: z.literal('sentence-done'), slideId: z.number().int(), done: z.boolean() }),
  z.object({ action: z.literal('sentence-reset'), slideId: z.number().int() }),
  z.object({
    action: z.literal('post-status'),
    postId: z.number().int(),
    status: z.enum(['pending', 'visible', 'hidden', 'answered']),
  }),
  z.object({ action: z.literal('clear-responses'), slideId: z.number().int() }),
  z.object({ action: z.literal('timer-reset') }),
  z.object({ action: z.literal('blank'), mode: z.enum(['black', 'white']).nullable() }),
  /** Countdown starten (Sekunden) oder beenden (null) */
  z.object({
    action: z.literal('countdown'),
    seconds: z
      .number()
      .int()
      .min(1)
      .max(4 * 3600)
      .nullable(),
  }),
  /** Pausenmodus starten (auch neu starten), verlängern, beenden */
  z.object({
    action: z.literal('pause-start'),
    seconds: z
      .number()
      .int()
      .min(60)
      .max(4 * 3600),
    question: z.boolean().default(true),
  }),
  z.object({ action: z.literal('pause-extend'), seconds: z.number().int().min(60).max(3600).default(300) }),
  z.object({ action: z.literal('pause-end') }),
  /** Countdown der Folie starten: ihre Phasen, sonst ihre Soll-Dauer */
  z.object({ action: z.literal('countdown-slide'), slideId: z.number().int() }),
  /** Phasen-Countdown: aktuelle Phase beenden und mit der nächsten weitermachen (letzte Phase: Countdown endet) */
  z.object({ action: z.literal('countdown-skip') }),
  /** Phasen beim Öffnen einer Folie automatisch starten – für diese Durchführung an/aus */
  z.object({ action: z.literal('countdown-auto'), enabled: z.boolean() }),
  /** Laufenden Countdown verlängern (bei Phasen: die aktuelle Phase) */
  z.object({ action: z.literal('countdown-extend'), seconds: z.number().int().min(1).max(3600) }),
  z.object({ action: z.literal('board'), slideId: z.number().int(), op: boardOp }),
  /** Breakout: Gruppe als fertig markieren oder zurücknehmen (Moderation) */
  z.object({ action: z.literal('team-done'), slideId: z.number().int(), team: z.number().int().min(0).max(1000), done: z.boolean() }),
  /** Sammelruf an alle Handys und den Beamer (null beendet ihn); Minuten nur als Hinweis – den Timer startet `countdown` */
  z.object({
    action: z.literal('callback'),
    callback: z
      .object({
        text: z.string().trim().max(200).default(''),
        minutes: z.number().int().min(1).max(60).nullable().default(null),
      })
      .nullable(),
  }),
  /** Aufgaben-Folie: Hilferuf einer Gruppe bzw. Person als erledigt markieren */
  z.object({ action: z.literal('task-help-clear'), slideId: z.number().int(), key: z.string().regex(/^[gp]\d{1,10}$/) }),
  /** Rundruf an alle Handys (null zieht ihn zurück) */
  z.object({
    action: z.literal('announce'),
    text: z.string().trim().min(1, 'Bitte eine Nachricht eingeben').max(ANNOUNCEMENT_MAX).nullable(),
  }),
  z.object({ action: z.literal('board-rights'), slideId: z.number().int(), rights: z.enum(BOARD_RIGHTS) }),
  /** Gruppen bilden: neu einteilen – n Gruppen oder Gruppen à n Personen, auf Wunsch nach Kennzeichnung gemischt */
  z.object({
    action: z.literal('teams-make'),
    slideId: z.number().int(),
    mode: z.enum(['count', 'size']),
    n: z.number().int().min(1).max(100),
    mix: z.boolean().default(false),
    /** Kennzeichnung (Index als Text, `none`) → Topf; Gruppen nur innerhalb eines Topfes */
    pools: z.record(z.string(), z.number().int().min(0).max(9)).optional(),
  }),
  /** Wer noch keiner Gruppe angehört, kommt in die kleinsten Gruppen */
  z.object({ action: z.literal('teams-fill'), slideId: z.number().int() }),
  /** Eine Person von Hand verschieben (team null = keine Gruppe) */
  z.object({
    action: z.literal('teams-move'),
    slideId: z.number().int(),
    participantId: z.number().int(),
    team: z.number().int().min(0).nullable(),
  }),
  z.object({ action: z.literal('teams-clear'), slideId: z.number().int() }),
  /** Person ohne Handy aufnehmen (z. B. vor Ort); mit bestehenden Gruppen kommt sie in die kleinste */
  z.object({
    action: z.literal('teams-add'),
    slideId: z.number().int(),
    name: participantName,
    tag: z.number().int().min(0).nullable().default(null),
  }),
  /** Handzeichen einer Art quittieren („gesehen“) – alle oder nur das einer Person */
  z.object({
    action: z.literal('signals-clear'),
    kind: z.enum(SIGNAL_KINDS),
    participantId: z.number().int().nullable().default(null),
  }),
  /** Zufallsauswahl: Person ziehen (team = Index in der geltenden Gruppeneinteilung) */
  z.object({ action: z.literal('pick-draw'), team: z.number().int().min(0).nullable().default(null) }),
  z.object({ action: z.literal('pick-show') }),
  z.object({ action: z.literal('pick-hide') }),
  z.object({ action: z.literal('pick-reset') }),
  /** Reihum: neue Reihenfolge (nach Beitritt, zufällig oder nach der ersten Karte auf der Wand `board`) */
  z.object({
    action: z.literal('turns-make'),
    source: z.enum(TURN_SOURCES),
    board: z.string().trim().max(60).default(''),
  }),
  /** Personen mit Namen, die noch fehlen, hinten anhängen */
  z.object({ action: z.literal('turns-fill') }),
  /** Person ohne Handy hinten anhängen */
  z.object({ action: z.literal('turns-add'), name: participantName }),
  z.object({ action: z.literal('turns-move'), participantId: z.number().int(), delta }),
  z.object({ action: z.literal('turns-remove'), participantId: z.number().int() }),
  /** Weiter/zurück in der Runde */
  z.object({ action: z.literal('turns-step'), delta }),
  /** Bestimmte Position (null = niemand ist dran) */
  z.object({ action: z.literal('turns-go'), index: z.number().int().min(0).nullable() }),
  z.object({ action: z.literal('turns-show'), visible: z.boolean() }),
  z.object({ action: z.literal('turns-clear') }),
  /** Einträge ohne Namen, ohne Beiträge und ohne Verbindung löschen („Unbekannte entfernen“) */
  z.object({ action: z.literal('unknown-remove') }),
]);
export type HostCommand = z.infer<typeof hostCommand>;

/** Kennung eines Blätterbefehls (neben dem Befehl im selben Body), siehe `isLate` in offline.ts */
export const navStamp = z.object({ sent: z.object({ tab: z.string().min(1).max(64), n: z.number().int().min(0) }).optional() });

/** Handzeichen von Teilnehmenden (`POST /api/p/signal`) */
export const signalInput = z.object({ kind: z.enum(SIGNAL_KINDS), active: z.boolean() });

/* ───────────────────────── Ansichten (über WebSocket) ───────────────────────── */

export type PostStatus = 'pending' | 'visible' | 'hidden' | 'answered';

export interface PostView {
  id: number;
  text: string;
  authorName: string | null;
  column: number | null;
  status: PostStatus;
  votes: number;
  createdAt: number;
  /** nur in der Teilnehmer-Ansicht: eigener Beitrag / selbst hochgevotet */
  mine?: boolean;
  voted?: boolean;
  /** Kartenwand: Gruppe, in der die Karte liegt */
  group?: number | null;
  /** Breakout: Arbeitsgruppe (Index der Einteilung), in der die Karte gesammelt wurde */
  team?: number | null;
  /** Nur in der Host-Ansicht: Teilnehmer-ID der Person (null = Moderation), z. B. zum Ordnen nach Reihum */
  authorId?: number | null;
}

/* ───────────── Kartenwand ───────────── */

export interface BoardGroupView {
  id: number;
  name: string;
  /** Anzahl Karten in der Gruppe */
  cards: number;
}

/**
 * Zustand einer Kartenwand für die aktuelle Folie. Die Karten selbst stehen in
 * `posts` (mit `group`), Einträge werden über Schlüssel (`c<id>`, `g<id>`) adressiert.
 */
export interface BoardView {
  name: string;
  mode: BoardMode;
  groups: BoardGroupView[];
  /** Einträge dieser Folie (Zuordnen, Punkte, Bewerten) – bei „Top N“ in Punkte-Reihenfolge */
  targets: string[];
  /** Platzierungen auf dieser Folie (Zuordnen) */
  places: Record<string, { lane: number; cell: number }>;
  /** Zeilen der Ergebnistabelle in Reihenfolge */
  rows: { key: string; fields: string[] }[];
  /** Punkte aus den anderen Punkte-Folien dieser Wand – für Top-Auswahl und Tabelle */
  totals: Record<string, number>;
  /** Was Teilnehmende gerade dürfen */
  rights: BoardRights;
  /** Nur Teilnehmende auf Sammel-Folien: wie viele Karten noch gehen */
  remaining?: number;
  /** Nur Teilnehmende: selbst angelegte Gruppen – die dürfen sie auch mit „eigene Karten“ umbenennen */
  ownGroups?: number[];
  /** Beamer und Steuerpult beim gruppenweisen Sammeln: Stand je Arbeitsgruppe */
  breakout?: BreakoutView | null;
  /** Nur Teilnehmende beim gruppenweisen Sammeln: die eigene Arbeitsgruppe (null: keiner zugeteilt) */
  myTeam?: MyTeamView | null;
  /** Kennzeichnungen der Wand (von ihrer ersten Sammel-Folie, z. B. S–XL) */
  tags: string[];
  /** Verteilung der Kennzeichnungen je Gruppe (`g<id>` → Anzahl je Kennzeichnung), z. B. „XL 3 · L 2“ */
  tagCounts: Record<string, number[]>;
  /** Einträge mit gleich vielen Punkten wie ein anderer (Gleichstand wird benannt, nicht aufgelöst) */
  tied: string[];
  /** Einordnen: von der Moderation festgelegte Kategorien je Eintrag */
  chosen: Record<string, number[]>;
  /**
   * Bewerten: Wert je Eintrag und Kriterium, der nicht aus Stimmen kommt – Festlegung
   * der Moderation, sonst bei Kennzeichnungs-Kriterien der Durchschnitt der Karten,
   * sonst null (Stimmen stehen im Ergebnis). Nur Einträge mit mindestens einem Wert.
   */
  rated: Record<string, (number | null)[]>;
  /** Bewerten: welche Werte die Moderation festgelegt hat (je Kriterium) */
  ratedFixed: Record<string, boolean[]>;
}

/** Arbeitsgruppe beim gruppenweisen Sammeln */
export interface BreakoutTeamView {
  index: number;
  name: string;
  /** Sichtbare Karten der Gruppe */
  cards: number;
  members: number;
  done: boolean;
}

export interface BreakoutView {
  teams: BreakoutTeamView[];
  /** Anzahl fertiger Gruppen */
  done: number;
}

export interface MyTeamView {
  index: number;
  name: string;
  done: boolean;
  /** Die anderen in der Gruppe */
  members: string[];
}

/** Wand einer Folie im Archiv: Ansicht wie live plus alle Karten */
export interface BoardSummary {
  view: BoardView;
  cards: PostView[];
}

/**
 * Folie, die jederzeit Beiträge annimmt – Parkplatz (Sammel-Folie) oder Q&A mit
 * „jederzeit“ –, erreichbar von jeder Folie aus. Nur die eigenen Beiträge.
 */
export interface ParkingView {
  slideId: number;
  kind: 'board' | 'qa';
  title: string;
  tags: string[];
  remaining: number;
  /** Q&A: Fragen erscheinen erst nach Freigabe */
  moderated: boolean;
  mine: PostView[];
}

/** Eingang im Steuerpult: alle Beiträge einer jederzeit offenen Folie, unabhängig von der aktuellen Folie */
export interface InboxView {
  slideId: number;
  kind: 'board' | 'qa';
  title: string;
  /** Wird die Folie (bzw. eine Sammel-Folie derselben Wand) gerade gezeigt? */
  here: boolean;
  tags: string[];
  posts: PostView[];
}

/** Folie, wie sie das Publikum sieht – bei Quizfragen ohne Lösung, bis sie aufgelöst ist. */
export type PublicSlide =
  | Exclude<Slide, { type: 'quiz' | 'download' | 'tasks' }>
  | { id: number; type: 'quiz'; position: number; config: Omit<SlideConfigs['quiz'], 'correct'> & { correct?: number[] } }
  // Dateien ohne Kennung – die ist das Zugriffsrecht und kommt erst mit der Freigabe (`ParticipantView.downloads`)
  | { id: number; type: 'download'; position: number; config: PublicDownloadConfig }
  | { id: number; type: 'tasks'; position: number; config: PublicTasksConfig };

/** Branding, wie es Beamer und Publikum bekommen (Logo als URL, nicht als Daten). */
export interface BrandView {
  name: string;
  accent: string;
  chart: string;
  logoUrl: string | null;
}

export interface RunInfo {
  id: number;
  title: string;
  code: string | null;
  ended: boolean;
  brand: BrandView | null;
}

export interface SentenceView {
  text: string;
  /** Satzanfang ohne Auslassungspunkte und die angehängten Wörter – für Animationen */
  start: string;
  appended: string[];
  round: number;
  revealed: boolean;
  done: boolean;
  words?: WordCount[];
}

export interface QuizView {
  phase: QuizState['phase'];
  closesAt: number | null;
  revealed: boolean;
}

export interface ParticipantView {
  kind: 'participant';
  run: RunInfo;
  serverTime: number;
  /** Freigegebene Unterlagen (Dateien und Links) – oben in der Kopfzeile, auf jeder Folie */
  downloads: DownloadItem[];
  name: string | null;
  /** Ohne Namen: wofür die Präsentation ihn irgendwo braucht – das Handy fragt dann gleich beim Beitritt */
  nameUses: NameUse[];
  slide: PublicSlide | null;
  slideIndex: number;
  slideCount: number;
  locked: boolean;
  /** Eigene Antwort auf die aktuelle Folie (bzw. Runde beim Satz-Spiel) */
  response: unknown;
  /** Bei Quizfragen nach dem Auflösen: eigene Punkte für diese Frage */
  quizPoints: number | null;
  quiz: QuizView | null;
  sentence: SentenceView | null;
  /** Sichtbare Beiträge (Q&A, Brainstorming, Pinnwand) und eigene offene Antworten */
  posts: PostView[];
  /** Nicht mitgeschickte fremde Beiträge bzw. Karten (über `MAX_POSTS_TO_PHONES`); fehlt = keine */
  postsOmitted?: number;
  /** Eigener Platz in der Rangliste, falls die Rangliste gezeigt wird */
  rank: { rank: number; points: number; of: number } | null;
  /** Quiz-Finale: eigener Platz (auf dem Treppchen erst nach dem Aufdecken) */
  podium?: MyPodium | null;
  leaderboard: boolean;
  /** Link zu den freigegebenen Folien und Ergebnissen (falls freigegeben) */
  handoutUrl: string | null;
  /** Aufgedeckter Animationsschritt der aktuellen Folie */
  buildStep: number;
  /** Bild der nächsten Folie zum Vorladen (nur mit „Folien auf Handys zeigen“) */
  preload: string[];
  board: BoardView | null;
  parking: ParkingView[];
  countdown: Countdown | null;
  /** Eigene Gruppe aus der letzten Einteilung bis zur aktuellen Folie */
  team: ParticipantTeam | null;
  /** Aufgaben-Folie mit Gruppen: eigener Treffpunkt und Rollen in der Gruppe (nie die anderer Gruppen) */
  taskTeam?: TaskTeamView | null;
  /** Laufende Pause mit der eigenen Rückmeldung */
  pause?: ParticipantPause | null;
  /** Eigene aktive Handzeichen mit Ablaufzeitpunkt (Serverzeit) */
  signals?: Partial<Record<SignalKind, number>>;
  /** Bei der Zufallsauswahl gezogen: „Du bist dran!“ */
  picked?: boolean;
  /** Sammelruf „zurück ins Plenum“, solange er gilt */
  callback?: Callback | null;
  /** Rundruf der Moderation, solange er gilt */
  announcement?: Announcement | null;
  /** Reihum: eigene Position, solange eine Reihenfolge besteht und man darin steht */
  myTurn?: MyTurnView | null;
  /** Feedback mit Rückblick: eigene Karten der genannten Wand (z. B. Erwartungen vom Anfang) */
  recall?: string[] | null;
  /** Aufgaben-Folie: Haken (bei „die Gruppe meldet fertig“ der gemeinsame Stand der eigenen Gruppe) und eigener Hilferuf */
  task?: ParticipantTaskView | null;
}

export interface ParticipantTaskView {
  /** Abgehakte Unteraufgaben – eigene bzw. die der eigenen Gruppe */
  done: number[];
  /** Die Gruppe meldet gemeinsam fertig */
  byGroup: boolean;
  /** Hilfe gerufen (von der eigenen Gruppe bzw. von einem selbst) */
  help: boolean;
}

export interface ParticipantPause extends Pause {
  vote: PauseVote | null;
}

/** Pause auf dem Beamer: nur zusammengefasste Zahlen, nie einzelne Rückmeldungen */
export interface DisplayPause extends Pause {
  /** Bisherige Beiträge (Antworten und Karten) aller Folien */
  contributions: number;
  /** Bisher beigetretene Teilnehmende */
  participants: number;
}

/** Stand der Pause im Steuerpult */
export interface PauseStats {
  /** „Ich bin wieder da“ gemeldet */
  ready: number;
  /** Verbundene Teilnehmende */
  connected: number;
  /** Anzahl Antworten auf die Energie-Frage je Stufe 1…5 */
  energy: [number, number, number, number, number];
  /** Durchschnitt der Energie (null ohne Antworten) */
  energyAverage: number | null;
}

/** Person in einer Gruppeneinteilung; die ID bekommt nur das Steuerpult (zum Verschieben) */
export interface TeamMember {
  id?: number;
  name: string;
  tag: number | null;
}

/** Gruppen bilden: Stand auf Beamer und im Steuerpult */
export interface TeamsView {
  groups: { name: string; members: TeamMember[] }[];
  /** Mit Namen, aber (noch) ohne Gruppe */
  unassigned: TeamMember[];
  /** Beigetreten, aber noch ohne Namen – können nicht eingeteilt werden */
  unnamed: number;
}

export interface TaskGroupView {
  name: string;
  members: string[];
  /** Aufgabe dieser Gruppe (reihum aus `groupTasks`), null = alle dasselbe */
  task: string | null;
  /** Mitglieder, die alle Unteraufgaben abgehakt haben */
  finished: number;
  /** Namen der fertigen Mitglieder (Teilmenge von `members`) */
  finishedNames: string[];
  /** Die Gruppe meldet gemeinsam fertig: abgehakte Unteraufgaben der Gruppe (sonst fehlt das Feld) */
  stepsDone?: number;
  /** Index der Gruppe in der Einteilung – die Aufgabe bei Rotation leiten Clients mit `groupTask` ab */
  index?: number;
  /** Treffpunkt (Steuerpult vollständig, Beamer nur Räume – keine Links) */
  place?: string | null;
  /** Nur Steuerpult: Rollen je Mitglied, in der Reihenfolge von `members` */
  memberRoles?: string[][];
}

/** Aufgaben-Folie: was ein Handy über die eigene Gruppe zusätzlich erfährt */
export interface TaskTeamView {
  place: string | null;
  /** Eigene Rollen (gebündelt, wenn die Gruppe kleiner ist als die Zahl der Rollen) */
  roles: string[];
  /** Die anderen mit Namen und ihren Rollen */
  members: { name: string; roles: string[] }[];
}

export interface ParticipantTeam {
  slideId: number;
  /** Index der Gruppe in der Einteilung (Aufgabe je Gruppe: `groupTask`) */
  index: number;
  name: string;
  /** Die anderen in der Gruppe */
  members: string[];
}

/** Links für Teilnehmende nach dem Ende (Folien-Freigabe, Fotoprotokoll ohne Namen) */
export interface EndedLinks {
  handoutUrl: string | null;
  protocolUrl: string | null;
}

export interface DisplayView {
  kind: 'display';
  run: RunInfo;
  serverTime: number;
  /** Freigegebene Datei-Folien (nur IDs – die Bühne zeigt „freigegeben“, nie Links) */
  downloadsReleased?: number[];
  participants: number;
  slide: PublicSlide | null;
  slideIndex: number;
  slideCount: number;
  locked: boolean;
  resultsVisible: boolean;
  /** Anzahl Personen, die auf die aktuelle Folie (Runde) geantwortet haben */
  answers: number;
  results: SlideResults | null;
  quiz: QuizView | null;
  sentence: SentenceView | null;
  posts: PostView[];
  /** Groß gezeigter Beitrag – von der aktuellen Folie oder aus dem Eingang (Parkplatz, jederzeit offene Fragen) */
  spotlight: PostView | null;
  /** Der groß gezeigte Beitrag ist eine Frage (Kennzeichnung „Frage“ auf dem Beamer, auch außerhalb der Q&A-Folie) */
  spotlightQuestion: boolean;
  leaderboard: LeaderboardEntry[] | null;
  showJoin: boolean;
  /** Bilder der nächsten Folie vorab laden, damit der Wechsel nicht flackert */
  preload: string[];
  /** Aufgedeckter Animationsschritt der aktuellen Folie */
  buildStep: number;
  blank: 'black' | 'white' | null;
  board: BoardView | null;
  countdown: Countdown | null;
  teams: TeamsView | null;
  /** Aufgaben-Folie: Gruppen der letzten Einteilung davor mit ihrer Aufgabe (null ohne Einteilung) */
  taskGroups?: TaskGroupView[] | null;
  /** Aufgaben-Folie: Haken je Unteraufgabe und wer fertig ist */
  taskProgress?: TaskProgress | null;
  pause?: DisplayPause | null;
  /** Zufallsauswahl: gezogener Name groß auf dem Beamer */
  picked?: string | null;
  /** Sammelruf „zurück ins Plenum“, solange er gilt */
  callback?: Callback | null;
  /** Reihum: wer dran ist (und auf Wunsch die ganze Reihenfolge) */
  turns?: TurnsDisplayView | null;
  /** Einige haben die Verbindung verloren: Beitritt dezent in der Ecke zeigen (nur Mitmach-Folien) */
  rejoin?: boolean;
  /** Quiz-Finale: Treppchen (verdeckte Stufen ohne Namen) und die Plätze darunter */
  podium?: PodiumView | null;
  /** Beitritts-Folie „Willkommen“: Anfangsbuchstaben der Verbundenen (nie Namen) */
  joinFaces?: JoinFaces | null;
  /** Offline-Modus: Ansicht vom Steuerpult im selben Browser, Mitmachen geht gerade nicht (setzt nie der Server) */
  offline?: boolean;
  /** Anonymer Beamer: keine Teilnehmerzahl, Namen sind Platzhalter („Person n“), Beiträge ohne Autor */
  anonymous?: boolean;
}

/** Steuerpult: QR-Code in der Ecke bei Verbindungsabbrüchen */
export interface HostRejoin {
  /** Für diese Durchführung eingeschaltet (Schalter im Steuerpult, sonst Einstellung der Präsentation) */
  enabled: boolean;
  /** Wie viele gerade als getrennt zählen */
  lost: number;
}

export interface HostSlideSummary {
  id: number;
  type: SlideType;
  headline: string;
  responses: number;
  /** Miniatur für importierte Folien */
  thumb: string | null;
  /** Ablaufplan: geplante Minuten (Soll-Dauer, sonst Summe der Phasen) */
  plannedMinutes?: number | null;
  /** Phasenfolge für den Countdown (leer: keine) */
  phases?: { label: string; minutes: number }[];
  /** Countdown startet beim Öffnen der Folie von selbst (Einstellung der Folie) */
  autoCountdown?: boolean;
  /** Abschnitt, der an dieser Folie beginnt (Zwischenüberschrift in der Folienübersicht) */
  section?: string;
  /** Ausgeblendet: beim Blättern übersprungen, lässt sich gezielt aufrufen */
  skipped?: boolean;
}

export interface HostView extends Omit<DisplayView, 'kind' | 'slide' | 'leaderboard'> {
  kind: 'host';
  /** QR-Code bei Verbindungsabbrüchen: Schalter und Stand (`rejoin` = gerade auf dem Beamer) */
  rejoinHint?: HostRejoin;
  /** Aufgaben-Folie: wer (mit Namen) noch nicht alles abgehakt hat – nie Beamer oder Handys */
  taskOpen?: TaskOpenPerson[] | null;
  /** Aufgaben-Folie: wer Hilfe braucht (seit wann) – nie Beamer oder Handys */
  taskHelp?: TaskHelpEntry[] | null;
  slide: Slide | null;
  state: RunState;
  displayToken: string;
  presentationId: number;
  slides: HostSlideSummary[];
  /** Alle Beiträge der aktuellen Folie, auch nicht freigegebene und ausgeblendete */
  posts: PostView[];
  leaderboard: LeaderboardEntry[];
  /** Genau das, was der Beamer gerade zeigt – für die Vorschau im Steuerpult */
  display: DisplayView;
  /** Referentenansicht – erreicht nie Beamer oder Publikum */
  notes: string;
  nextSlide: Slide | null;
  startedAt: number;
  targetMinutes: number | null;
  handoutUrl: string | null;
  /** Rückmeldungen der laufenden Pause */
  pauseStats?: PauseStats | null;
  /** Handzeichen – nur für die Moderation */
  signals: SignalsView;
  picker: PickerView;
  /** Reihum mit IDs (zum Verschieben) und Verbindungsstatus */
  turnsHost: TurnsHostView;
  /** Wer gerade verbunden ist */
  presence: PresenceView;
  /** Wer welche Unterlagen geöffnet hat (Datei-Folien, freigegeben oder mit Meldungen) */
  downloads: DownloadStats[];
  /** Probelauf: wird nicht archiviert, Testteilnehmende möglich */
  rehearsal: boolean;
  /** Davon simulierte Testteilnehmende (in `participants` mitgezählt) */
  fakeParticipants: number;
  /** Probelauf: Testteilnehmende antworten von selbst */
  simulating: boolean;
  /** Geöffnete Beamer-Fenster und wie viele davon gerade verdeckt bzw. minimiert sind */
  displays: { connected: number; hidden: number };
  /** Parkplatz und jederzeit offene Q&A – immer, egal welche Folie läuft */
  inbox: InboxView[];
}

/* ───────────────────── Laserpointer & Zeichnen ─────────────────────
 * Laufen direkt über den WebSocket des Hosts und werden an Beamer und Hosts
 * weitergereicht, gebündelt auch an Handys, die gerade dieselbe Bildfolie zeigen –
 * flüchtig, nicht in der Datenbank. Koordinaten sind auf die
 * 16:9-Bühne normiert (0…1).
 */
const coord = z.number().min(0).max(1);
export const inkEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pointer'), x: coord, y: coord }),
  z.object({ type: z.literal('pointer-off') }),
  z.object({
    type: z.literal('stroke'),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    points: z
      .array(z.tuple([coord, coord]))
      .min(1)
      .max(100),
    done: z.boolean(),
  }),
  z.object({ type: z.literal('clear') }),
]);
export type InkEvent = z.infer<typeof inkEvent>;
export interface InkStroke {
  id: string;
  points: [number, number][];
}

/** Nachricht des Beamer-Fensters an den Server: ist das Fenster gerade sichtbar? */
export const displayMessage = z.object({ type: z.literal('visibility'), hidden: z.boolean() });
export type DisplayMessage = z.infer<typeof displayMessage>;

export type ServerMessage =
  | { type: 'view'; view: ParticipantView | DisplayView | HostView }
  | { type: 'error'; message: string }
  | ({ type: 'ended' } & Partial<EndedLinks>)
  | { type: 'ink'; event: InkEvent }
  | { type: 'ink-state'; strokes: InkStroke[] }
  /** Nur an Handys: gesammelte Änderungen seit der letzten Sendung (siehe `ink.ts`) */
  | { type: 'ink-batch'; events: InkEvent[] };

/* ───────────── Freigabe für Teilnehmende (/h/:token) ───────────── */

export type HandoutSlide =
  | { type: 'image'; title: string; image: string; width: number; height: number }
  | { type: 'content'; title: string; body: string }
  | { type: 'results'; slide: PublicSlide; results: SlideResults }
  | { type: 'sentence'; headline: string; sentence: string }
  | { type: 'board'; headline: string; mode: BoardMode; columns: string[]; entries: HandoutBoardEntry[] }
  /** Aufgabe: Unteraufgaben mit Zahl der Haken (`null` ohne Abhaken), Fertige nur gezählt – keine Gruppen, keine Namen */
  | {
      type: 'tasks';
      title: string;
      body: string;
      steps: { label: string; minutes: number; done: number | null }[];
      finished: number | null;
      /** Fertig je Gruppe: `finished` und die Haken zählen Gruppen statt Personen */
      byGroup: boolean;
    };

/** Zusammengefasster Eintrag einer Kartenwand – Gruppen, nie einzelne Karten */
export interface HandoutBoardEntry {
  label: string;
  cards: number;
  place: string | null;
  dots: number | null;
  rating: string | null;
  fields: string[];
  /** Einordnen: gewählte bzw. festgelegte Kategorien mit Stimmen, z. B. „Zeit (festgelegt) · Umsatz 4“ */
  choices?: string | null;
  /** Verteilung der Kennzeichnungen, z. B. „XL 3 · L 2“ */
  tags?: string | null;
}

export interface HandoutData {
  title: string;
  date: string;
  brand: BrandView | null;
  slides: HandoutSlide[];
}
