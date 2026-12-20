import { z } from 'zod';
import type { RunState } from './state.ts';

/* ───────────────────────── Stimmungsbarometer / Handzeichen ─────────────────────────
 * Teilnehmende geben jederzeit dezent ein Signal („Zu schnell“, „Frage“, „Pause“).
 * Gespeichert wird nur der Zeitpunkt je Person und Art in `RunState.signals`; ein
 * Signal erlischt nach SIGNAL_TTL_MS. Abgelaufene Einträge werden beim Lesen
 * herausgefiltert und beim nächsten Schreiben entfernt – kein Timer im Speicher.
 */

/** Feste Liste – neue Arten hier anhängen (Reihenfolge = Anzeige-Reihenfolge) */
export const SIGNAL_KINDS = ['fast', 'question', 'break'] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const SIGNAL_LABELS: Record<SignalKind, string> = {
  fast: 'Zu schnell',
  question: 'Frage',
  break: 'Pause bitte',
};

/** Ein Signal gilt drei Minuten */
export const SIGNAL_TTL_MS = 3 * 60 * 1000;

/** Signal-Zeitpunkte (ms) je Art und Person (Schlüssel: Teilnehmer-ID) */
export type SignalStore = Partial<Record<SignalKind, Record<string, number>>>;

const alive = (at: number, now: number) => now - at < SIGNAL_TTL_MS && at <= now + 60_000;

/** Ohne abgelaufene Einträge (und ohne leere Arten) */
export function pruneSignals(store: SignalStore | undefined, now: number): SignalStore {
  const next: SignalStore = {};
  for (const kind of SIGNAL_KINDS) {
    const entries = Object.entries(store?.[kind] ?? {}).filter(([, at]) => alive(at, now));
    if (entries.length > 0) next[kind] = Object.fromEntries(entries);
  }
  return next;
}

/** Signal einer Person setzen (erneutes Setzen verlängert es) oder zurücknehmen */
export function setSignal(state: RunState, kind: SignalKind, participantId: number, active: boolean, now: number): RunState {
  const signals = pruneSignals(state.signals, now);
  const own = { ...signals[kind] };
  if (active) own[participantId] = now;
  else delete own[participantId];
  if (Object.keys(own).length > 0) signals[kind] = own;
  else delete signals[kind];
  return { ...state, signals };
}

/** Moderation hat die Signale einer Art gesehen: alle zurücksetzen */
/** Handzeichen einer Art quittieren – alle oder nur das einer Person */
export function clearSignals(state: RunState, kind: SignalKind, now: number, participantId: number | null = null): RunState {
  const signals = pruneSignals(state.signals, now);
  if (participantId === null) delete signals[kind];
  else if (signals[kind]) {
    const rest = { ...signals[kind] };
    delete rest[participantId];
    if (Object.keys(rest).length > 0) signals[kind] = rest;
    else delete signals[kind];
  }
  return { ...state, signals };
}

/**
 * Ein Handzeichen im Steuerpult: wer (null = ohne Namen), seit wann und bis wann.
 * Gezählt wird im Browser, damit Signale auch ohne neue Ansicht erlöschen.
 */
export interface SignalEntry {
  /** Teilnehmer-ID – nur im Steuerpult, zum einzelnen Quittieren */
  id: number;
  name: string | null;
  at: number;
  until: number;
}

/** Nur für die Moderation – nie Beamer oder Publikum */
export type SignalsView = Record<SignalKind, SignalEntry[]>;

export function signalsView(store: SignalStore | undefined, now: number, names: ReadonlyMap<number, string> = new Map()): SignalsView {
  const live = pruneSignals(store, now);
  const view = {} as SignalsView;
  for (const kind of SIGNAL_KINDS) {
    view[kind] = Object.entries(live[kind] ?? {})
      .map(([id, at]) => ({ id: Number(id), name: names.get(Number(id)) ?? null, at, until: at + SIGNAL_TTL_MS }))
      .sort((a, b) => a.at - b.at);
  }
  return view;
}

/** Für Teilnehmende: eigene aktive Signale mit Ablaufzeitpunkt */
export function ownSignals(store: SignalStore | undefined, participantId: number, now: number): Partial<Record<SignalKind, number>> {
  const own: Partial<Record<SignalKind, number>> = {};
  for (const kind of SIGNAL_KINDS) {
    const at = store?.[kind]?.[participantId];
    if (at !== undefined && alive(at, now)) own[kind] = at + SIGNAL_TTL_MS;
  }
  return own;
}

/** Noch nicht abgelaufene Signale zählen (Serverzeit `now`) */
export const activeSignals = (entries: SignalEntry[], now: number) => entries.filter((e) => e.until > now);
export const countActive = (entries: SignalEntry[], now: number) => activeSignals(entries, now).length;

/* ───────────────────────── Zufallsauswahl ───────────────────────── */

export interface PickerState {
  /** Bereits gezogene Teilnehmer-IDs (inkl. der aktuellen) – bis „Neu starten“ */
  drawn: number[];
  current: number | null;
  /** Name groß auf dem Beamer */
  shown: boolean;
}

export const emptyPicker = (): PickerState => ({ drawn: [], current: null, shown: false });

/**
 * Einteilung, die an Position `index` gilt: die letzte „Gruppen bilden“-Folie bis
 * dorthin (in Folienreihenfolge), die schon Gruppen hat.
 */
export function teamsAt(
  slides: readonly { id: number; type: string }[],
  index: number,
  teams: Record<string, number[][]> | undefined,
): { slideId: number; groups: number[][] } | null {
  if (!teams || index < 0) return null;
  for (let i = Math.min(index, slides.length - 1); i >= 0; i--) {
    const slide = slides[i]!;
    if (slide.type !== 'teams') continue;
    const groups = teams[slide.id];
    if (groups?.length) return { slideId: slide.id, groups };
  }
  return null;
}

/** Wer gezogen werden kann: mit Namen, noch nicht gezogen, ggf. nur aus einer Gruppe */
export function pickCandidates(named: Iterable<number>, drawn: readonly number[], group: readonly number[] | null = null): number[] {
  const done = new Set(drawn);
  const inGroup = group ? new Set(group) : null;
  return [...named].filter((id) => !done.has(id) && (!inGroup || inGroup.has(id)));
}

/** Eine Person ziehen; `random(n)` liefert eine ganze Zahl in [0, n) */
export function drawPick(picker: PickerState, candidates: readonly number[], random: (n: number) => number): PickerState | null {
  if (candidates.length === 0) return null;
  const id = candidates[random(candidates.length)]!;
  return { ...picker, drawn: [...picker.drawn, id], current: id };
}

/** Zufallsauswahl im Steuerpult */
export interface PickerView {
  current: string | null;
  shown: boolean;
  /** Anzahl bereits gezogener Personen */
  drawn: number;
  /** Noch ziehbar (mit Namen, nicht gezogen) */
  remaining: number;
  /** Gruppen der geltenden Einteilung mit noch ziehbaren Personen */
  groups: { name: string; remaining: number }[];
}

/* ───────────────────────── Anwesenheit ───────────────────────── */

/** Wer gerade verbunden ist – nur im Steuerpult */
/** aktiv = mindestens ein sichtbarer Tab, inaktiv = verbunden, aber App/Tab im Hintergrund, getrennt = keine Verbindung */
export type PresenceStatus = 'active' | 'idle' | 'offline';
export const PRESENCE_LABELS: Record<PresenceStatus, string> = { active: 'aktiv', idle: 'inaktiv', offline: 'getrennt' };

export interface PresenceView {
  /** Mit Namen: aktiv, inaktiv, getrennt – darin alphabetisch. `since` = seit wann inaktiv/getrennt (falls bekannt) */
  people: { name: string; status: PresenceStatus; since: number | null }[];
  /** Ohne Namen: nur Zahlen */
  unnamed: Record<PresenceStatus, number>;
  /** Simulierte Testteilnehmende (Probelauf) – nicht in der Liste */
  simulated: number;
  /** Einträge ohne Namen, ohne Spuren und ohne Verbindung – „Unbekannte entfernen“ löscht sie */
  removable: number;
}

/**
 * Anwesenheit aus den offenen Verbindungen (`hiddenAt` = seit wann der Tab verdeckt ist, `null` = sichtbar)
 * und den Trennungszeitpunkten. Eine Person kann mehrere Verbindungen haben; eine sichtbare genügt für „aktiv“.
 */
export function presenceOf(input: {
  names: ReadonlyMap<number, string>;
  total: number;
  fakeIds: ReadonlySet<number>;
  connections: readonly { participantId: number; hiddenAt: number | null }[];
  left: ReadonlyMap<number, number>;
  /** Unbekannte Einträge ohne Spuren (IDs); gezählt werden nur die ohne Verbindung */
  unknown?: readonly number[];
}): PresenceView {
  const idleSince = new Map<number, number | null>();
  for (const c of input.connections) {
    const prev = idleSince.get(c.participantId);
    if (prev === null || c.hiddenAt === null) idleSince.set(c.participantId, null);
    else idleSince.set(c.participantId, Math.max(prev ?? 0, c.hiddenAt));
  }
  const statusOf = (id: number): { status: PresenceStatus; since: number | null } => {
    if (!idleSince.has(id)) return { status: 'offline', since: input.left.get(id) ?? null };
    const since = idleSince.get(id) ?? null;
    return since === null ? { status: 'active', since: null } : { status: 'idle', since };
  };
  const order: Record<PresenceStatus, number> = { active: 0, idle: 1, offline: 2 };
  const people: PresenceView['people'] = [];
  for (const [id, name] of input.names) if (!input.fakeIds.has(id)) people.push({ name, ...statusOf(id) });
  people.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name, 'de'));
  const unnamed: Record<PresenceStatus, number> = { active: 0, idle: 0, offline: 0 };
  for (const id of idleSince.keys()) if (!input.names.has(id) && !input.fakeIds.has(id)) unnamed[statusOf(id).status]++;
  const unnamedTotal = Math.max(0, input.total - people.length - input.fakeIds.size);
  unnamed.offline = Math.max(0, unnamedTotal - unnamed.active - unnamed.idle);
  const removable = (input.unknown ?? []).filter((id) => !idleSince.has(id)).length;
  return { people, unnamed, simulated: input.fakeIds.size, removable };
}

/* ───────────────────────── Reihum (Redereihenfolge) ───────────────────────── */

/**
 * Feste Reihenfolge für Runden „reihum“ (Erwartungen, Karten einbringen,
 * Feedback). Gilt für die ganze Durchführung, damit das Feedback am Ende in
 * derselben Reihenfolge läuft wie die Erwartungsrunde am Anfang.
 */
export interface TurnsState {
  /** Teilnehmer-IDs in Reihenfolge */
  order: number[];
  /** Index der Person, die gerade dran ist (null = Runde nicht gestartet) */
  current: number | null;
  /** Reihenfolge als Liste groß auf dem Beamer */
  shown: boolean;
}

export const emptyTurns = (): TurnsState => ({ order: [], current: null, shown: false });

/** Wie eine neue Reihenfolge entsteht: Beitritt, Zufall oder erste Karte auf einer Wand */
export const TURN_SOURCES = ['joined', 'random', 'board'] as const;
export type TurnSource = (typeof TURN_SOURCES)[number];

/** Weiter/zurück; „Weiter“ nach der letzten Person beendet die Runde (und blendet die Liste aus), vor dem Anfang endet sie nicht */
export function stepTurn(turns: TurnsState, delta: number): TurnsState {
  if (turns.order.length === 0) return turns;
  // Runde zu Ende: auch die große Liste auf dem Beamer schließen
  if (delta > 0 && turns.current === turns.order.length - 1) return { ...turns, current: null, shown: false };
  const from = turns.current ?? -1;
  const next = Math.min(turns.order.length - 1, Math.max(0, from + delta));
  return { ...turns, current: next };
}

/**
 * Blättern während einer laufenden Runde (Presenter, Pfeiltasten, „Weiter“ im Steuerpult):
 * „Weiter“ wählt die nächste Person, nach der letzten endet die Runde; „Zurück“ geht zur
 * vorigen Person. `null` = die Runde nimmt den Schritt nicht, es wird normal geblättert
 * (keine Runde, „Zurück“ bei der ersten Person, oder der Beamer zeigt die Runde nicht:
 * `onStage` = keine Bildfolie bzw. Rangliste, wo „Jetzt · Danach“ steht).
 */
export function stepRound(turns: TurnsState, delta: number, onStage = true): TurnsState | null {
  if (turns.current === null || turns.order.length === 0) return null;
  // Nie unsichtbar: Zeigt der Beamer die Runde nicht (Bildfolie ohne Liste), blättert „Weiter“ wie immer
  if (!onStage && !turns.shown) return null;
  if (delta < 0 && turns.current === 0) return null;
  return stepTurn(turns, delta);
}

/** Bis so viele Personen zeigt der Beamer die ganze Reihenfolge (3 Spalten × 6 Zeilen passen auf die Bühne), darüber einen Ausschnitt */
export const TURNS_FULL_LIST_MAX = 18;
/** Ausschnitt: so viele Erledigte vor und so viele Kommende nach der aktuellen Person */
export const TURNS_WINDOW_BEFORE = 2;
export const TURNS_WINDOW_AFTER = 7;

/**
 * Sichtbarer Ausschnitt der Reihenfolge auf dem Beamer (`start` bis ausschließlich `end`),
 * `before`/`after` = ausgeblendete Personen davor/danach. Bis `TURNS_FULL_LIST_MAX` alle;
 * darüber ein gleich langes Fenster um die aktuelle Person (am Anfang/Ende verschoben,
 * damit die Liste beim Weiterklicken nicht springt; vor dem Start von vorn).
 */
export function turnsWindow(count: number, current: number | null): { start: number; end: number; before: number; after: number } {
  if (count <= TURNS_FULL_LIST_MAX) return { start: 0, end: count, before: 0, after: 0 };
  const size = TURNS_WINDOW_BEFORE + 1 + TURNS_WINDOW_AFTER;
  const start = Math.max(0, Math.min(count - size, (current ?? 0) - TURNS_WINDOW_BEFORE));
  const end = start + size;
  return { start, end, before: start, after: count - end };
}

/** Person um `delta` Plätze verschieben; „dran“ bleibt bei derselben Person */
export function moveTurn(turns: TurnsState, participantId: number, delta: number): TurnsState {
  const i = turns.order.indexOf(participantId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= turns.order.length) return turns;
  const order = [...turns.order];
  [order[i], order[j]] = [order[j]!, order[i]!];
  const currentId = turns.current === null ? null : turns.order[turns.current];
  return { ...turns, order, current: currentId === null || currentId === undefined ? turns.current : order.indexOf(currentId) };
}

/** `current` nach einer Änderung der Reihenfolge wieder auf dieselbe Person setzen */
function keepCurrent(before: TurnsState, order: number[]): number | null {
  if (before.current === null || order.length === 0) return null;
  const id = before.order[before.current];
  const at = id === undefined ? -1 : order.indexOf(id);
  if (at >= 0) return at;
  // Die Person, die dran war, fehlt: die nächste in der Reihe ist dran
  const kept = before.order.slice(0, before.current).filter((pid) => order.includes(pid)).length;
  return Math.min(kept, order.length - 1);
}

/** Person aus der Reihenfolge nehmen; war sie dran, ist die nächste dran */
export function removeTurn(turns: TurnsState, participantId: number): TurnsState {
  const order = turns.order.filter((id) => id !== participantId);
  return { ...turns, order, current: keepCurrent(turns, order) };
}

/** Nur bekannte Personen (gelöschte oder namenlose fallen heraus), „dran“ bleibt bei derselben Person */
export function liveTurns(turns: TurnsState | null | undefined, known: { has(id: number): boolean }): TurnsState {
  if (!turns) return emptyTurns();
  const seen = new Set<number>();
  const order = turns.order.filter((id) => known.has(id) && !seen.has(id) && !!seen.add(id));
  return { ...turns, order, current: keepCurrent(turns, order) };
}

/** Personen hinten anhängen, die noch nicht in der Reihenfolge stehen */
export function appendTurns(turns: TurnsState, ids: readonly number[]): TurnsState {
  const order = [...turns.order];
  for (const id of ids) if (!order.includes(id)) order.push(id);
  return { ...turns, order };
}

/**
 * Reihenfolge nach der ersten Karte: wer zuerst eine Karte geschrieben hat,
 * steht vorn; Personen ohne Karte folgen in ihrer bisherigen (Beitritts-)Reihenfolge.
 */
export function orderByFirstCard(people: readonly number[], firstCard: ReadonlyMap<number, number>): number[] {
  const index = new Map(people.map((id, i) => [id, i]));
  const withCard = people.filter((id) => firstCard.has(id));
  withCard.sort((a, b) => firstCard.get(a)! - firstCard.get(b)! || index.get(a)! - index.get(b)!);
  return [...withCard, ...people.filter((id) => !firstCard.has(id))];
}

/** Zufällig mischen (Fisher-Yates); `random(n)` liefert eine ganze Zahl in [0, n) */
export function shuffleTurns(people: readonly number[], random: (n: number) => number): number[] {
  const order = [...people];
  for (let i = order.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/**
 * Eigene Stelle in der Runde – nur während einer Runde (jemand ist dran oder die
 * Liste steht auf dem Beamer) und nur für Personen, die in der Reihe stehen.
 */
export function myTurn(turns: TurnsState, participantId: number): MyTurnView | null {
  const position = turns.order.indexOf(participantId);
  if (position < 0 || (turns.current === null && !turns.shown)) return null;
  return { position, of: turns.order.length, current: turns.current };
}

/**
 * Karten nach Person ordnen (Clustern): Reihenfolge wie reihum, wer dran ist
 * zuerst, Personen außerhalb der Reihe danach (in Reihenfolge ihrer ersten Karte),
 * Karten der Moderation (ohne Person) zuletzt.
 */
export function cardsByTurn<T extends { authorId?: number | null }>(
  posts: readonly T[],
  order: readonly number[],
  current: number | null,
): { authorId: number | null; posts: T[] }[] {
  const byAuthor = new Map<number | null, T[]>();
  for (const p of posts) {
    const key = p.authorId ?? null;
    const list = byAuthor.get(key);
    if (list) list.push(p);
    else byAuthor.set(key, [p]);
  }
  const currentId = current === null ? null : (order[current] ?? null);
  const rank = (id: number | null) => {
    if (id === null) return Number.MAX_SAFE_INTEGER;
    if (id === currentId) return -1;
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  return [...byAuthor.entries()]
    .map(([authorId, list], seen) => ({ authorId, posts: list, seen }))
    .sort((a, b) => rank(a.authorId) - rank(b.authorId) || a.seen - b.seen)
    .map(({ authorId, posts: list }) => ({ authorId, posts: list }));
}

/** Reihum im Steuerpult */
export interface TurnsHostView {
  order: { id: number; name: string; online: boolean }[];
  current: number | null;
  shown: boolean;
  /** Personen mit Namen, die noch nicht in der Reihenfolge stehen */
  missing: number;
  /** Wand-Namen der Präsentation (Folienreihenfolge) für „nach erster Karte“ */
  boards: string[];
}

/** Reihum auf dem Beamer: nur Namen */
export interface TurnsDisplayView {
  names: string[];
  current: number | null;
  shown: boolean;
}

/** Reihum auf dem eigenen Handy */
export interface MyTurnView {
  /** Eigene Position (0-basiert) und Länge der Runde */
  position: number;
  of: number;
  /** Wer gerade dran ist (null = noch niemand) */
  current: number | null;
}

/* ───────────────────────── Beitritts-Hinweis bei Verbindungsverlust ─────────────────────────
 * Haben einige Teilnehmende ihre Verbindung verloren (Tab geschlossen, Handy
 * gewechselt), zeigt der Beamer auf Mitmach-Folien dezent QR-Code und Code in
 * der Ecke. Wer getrennt ist, weiß nur `live.ts` (flüchtig im Speicher); als
 * „weg“ zählt, wer länger als REJOIN_GRACE_MS getrennt ist – kurze Aussetzer
 * (Funkloch, Neuladen) lösen nichts aus.
 */

/** So lange darf eine Verbindung weg sein, bevor die Person als „weg“ zählt */
export const REJOIN_GRACE_MS = 45_000;
/** … und mindestens dieser Anteil aller, die in dieser Sitzung verbunden waren */
export const REJOIN_MIN_SHARE = 0.1;

/**
 * Einstellung je Präsentation (`presentations.rejoin_hint`, fehlt = Standard): an/aus, ab wie vielen
 * Getrennten, und wie lange nach dem Verbindungsverlust eine Person höchstens mitzählt – wer dann
 * nicht zurück ist, ist gegangen oder unter einem neuen Eintrag wieder da und zählt nicht mehr.
 */
export const rejoinHintSchema = z.object({
  enabled: z.boolean(),
  minLost: z.number().int().min(1).max(50),
  minutes: z.number().int().min(1).max(30),
});
export type RejoinHint = z.infer<typeof rejoinHintSchema>;
export const DEFAULT_REJOIN_HINT: RejoinHint = { enabled: true, minLost: 2, minutes: 5 };
/** Gespeicherten Wert lesen – Unlesbares wird zum Standard */
export function parseRejoinHint(value: unknown): RejoinHint {
  const parsed = rejoinHintSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_REJOIN_HINT;
}

/** Soll der Beamer den Beitritt dezent anzeigen? `lost` = länger getrennt, `seen` = verbunden oder getrennt */
export function rejoinWanted(lost: number, seen: number, hint: RejoinHint = DEFAULT_REJOIN_HINT): boolean {
  if (!hint.enabled) return false;
  return lost >= Math.max(hint.minLost, Math.ceil(seen * REJOIN_MIN_SHARE));
}

/** Zählt mit: getrennt, nicht wieder verbunden, länger als die Schonfrist und kürzer als `maxAgeMs` weg */
const counts = (at: number, now: number, maxAgeMs: number) => now - at >= REJOIN_GRACE_MS && now - at < maxAgeMs;

/** Wie viele der getrennten Personen gerade als „weg“ zählen */
export function countLost(left: ReadonlyMap<number, number>, connected: ReadonlySet<number>, now: number, maxAgeMs: number): number {
  let n = 0;
  for (const [id, at] of left) if (!connected.has(id) && counts(at, now, maxAgeMs)) n++;
  return n;
}

/** Nächster Zeitpunkt, an dem jemand zu zählen beginnt oder aufhört (für den Timer in `live.ts`) */
export function nextRejoinChange(
  left: ReadonlyMap<number, number>,
  connected: ReadonlySet<number>,
  now: number,
  maxAgeMs: number,
): number | null {
  let next: number | null = null;
  for (const [id, at] of left) {
    if (connected.has(id)) continue;
    for (const t of [at + REJOIN_GRACE_MS, at + maxAgeMs]) if (t > now && (next === null || t < next)) next = t;
  }
  return next;
}
