import { teamLabel, type TeamAssignment } from './breakout.ts';
import type { SlideConfigs } from './slides.ts';
import { latestFirst, usesGroups, type TaskOpenPerson, type TaskProgress } from './tasks.ts';

/**
 * Aufgaben-Folie: Abhaken (abschaltbar), Fertig je Gruppe und „Wir brauchen Hilfe“.
 *
 * Gespeichert wird immer je Person in `responses` (`{done}`) – auch wenn die Gruppe fertig
 * meldet. Der Stand der Gruppe ist die Vereinigung der Haken ihrer jetzigen Mitglieder;
 * Aufheben nimmt den Haken bei allen Mitgliedern weg. So bleibt alles neustartsicher, ohne
 * Migration, in Export/CSV/„Antworten löschen“ enthalten, und eine geänderte Einteilung
 * rechnet einfach mit den neuen Mitgliedern. Geschickt wird je Klick nur die Änderung einer
 * Unteraufgabe (`taskCheckUpdates`), nicht der ganze Stand – sonst überschriebe der Klick
 * eines Mitglieds den gleichzeitigen eines anderen.
 *
 * Configs kommen ungeparst aus der Datenbank: Neue Felder immer mit Rückfall lesen.
 */

type TasksConfig = SlideConfigs['tasks'];
/** `at`: letzte Änderung der Haken (ms) – nur live, bestimmt die Reihenfolge der Fertigen */
type Row = { participantId: number; payload: unknown; at?: number };

/** Abhaken an (Standard, auch für ältere Folien ohne das Feld) */
export const isCheckable = (config: Pick<TasksConfig, 'checkable'>) => config.checkable !== false;

/** Meldet hier die Gruppe fertig? Nur mit Gruppen, entsprechender Einstellung und einer Einteilung davor. */
export function taskDoneByGroup(config: Pick<TasksConfig, 'groups' | 'doneBy'>, assignment: TeamAssignment | null): boolean {
  return (config.doneBy ?? 'person') === 'group' && usesGroups(config) && !!assignment && assignment.teams.length > 0;
}

/** Bereinigte Haken einer Antwort: nur vorhandene Unteraufgaben, ohne Doppelte, sortiert */
export function checksOf(config: Pick<TasksConfig, 'steps'>, payload: unknown): number[] {
  const done = (payload as { done?: unknown } | null)?.done;
  if (!Array.isArray(done)) return [];
  const count = config.steps.length;
  return [...new Set(done.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < count))].sort((a, b) => a - b);
}

/** Stand einer Gruppe: alles, was irgendein jetziges Mitglied abgehakt hat */
export function groupChecks(config: Pick<TasksConfig, 'steps'>, members: readonly number[], rows: readonly Row[]): number[] {
  const ids = new Set(members);
  const done = new Set<number>();
  for (const r of rows) if (ids.has(r.participantId)) for (const i of checksOf(config, r.payload)) done.add(i);
  return [...done].sort((a, b) => a - b);
}

/**
 * Zu schreibende Antworten für einen Klick: `actor` setzt bzw. hebt den Haken an `step` auf.
 * Mit Gruppe (`members`) hebt Aufheben den Haken bei allen Mitgliedern auf; ohne zählt nur
 * der eigene Stand. Nur geänderte Zeilen.
 */
export function taskCheckUpdates(
  config: Pick<TasksConfig, 'steps'>,
  rows: readonly Row[],
  actor: number,
  members: readonly number[] | null,
  step: number,
  done: boolean,
): { participantId: number; done: number[] }[] {
  if (!Number.isInteger(step) || step < 0 || step >= config.steps.length) throw new Error('Unbekannte Unteraufgabe');
  const current = new Map(rows.map((r) => [r.participantId, checksOf(config, r.payload)]));
  const targets = done || !members ? [actor] : [...new Set([actor, ...members])];
  const out: { participantId: number; done: number[] }[] = [];
  for (const id of targets) {
    const before = current.get(id) ?? [];
    if (before.includes(step) === done) continue;
    out.push({ participantId: id, done: done ? [...before, step].sort((a, b) => a - b) : before.filter((i) => i !== step) });
  }
  return out;
}

interface Unit {
  name: string | null;
  done: number[];
  group: boolean;
  /** Letzter Haken (bei Gruppen: irgendeines Mitglieds) */
  at?: number;
}

/** Gruppen der Einteilung und alle, die keiner Gruppe angehören (zählen für sich) */
function units(
  config: Pick<TasksConfig, 'steps'>,
  teams: readonly (readonly number[])[],
  rows: readonly Row[],
  names: ReadonlyMap<number, string>,
): Unit[] {
  const grouped = new Set(teams.flat());
  const out: Unit[] = teams.map((ids, i) => ({
    name: teamLabel(i),
    done: groupChecks(config, ids, rows),
    group: true,
    at: Math.max(0, ...rows.filter((r) => ids.includes(r.participantId)).map((r) => r.at ?? 0)),
  }));
  const seen = new Set<number>();
  for (const r of rows) {
    if (grouped.has(r.participantId)) continue;
    seen.add(r.participantId);
    out.push({ name: names.get(r.participantId) ?? null, done: checksOf(config, r.payload), group: false, at: r.at });
  }
  // Mit Namen, aber ohne Gruppe und ohne Haken – wie bei „jede Person“ auch offen
  for (const [id, name] of names) if (!grouped.has(id) && !seen.has(id)) out.push({ name, done: [], group: false });
  return out;
}

/** Fortschritt, wenn die Gruppe fertig meldet: `steps` und `finished` zählen Gruppen (plus Personen ohne Gruppe) */
export function groupTaskProgress(
  config: Pick<TasksConfig, 'steps'>,
  teams: readonly (readonly number[])[],
  rows: readonly Row[],
  names: ReadonlyMap<number, string>,
): TaskProgress {
  const count = config.steps.length;
  const steps = Array.from({ length: count }, () => 0);
  const finished: { name: string; at?: number }[] = [];
  let finishedUnnamed = 0;
  let working = 0;
  for (const u of units(config, teams, rows, names)) {
    for (const i of u.done) steps[i]!++;
    if (u.done.length === count) {
      if (u.name === null) finishedUnnamed++;
      else finished.push({ name: u.name, at: u.at });
    } else if (u.done.length > 0) working++;
  }
  return { steps, finished: finished.sort(latestFirst).map((f) => f.name), finishedUnnamed, working };
}

/** Noch nicht fertig: Gruppen (auch ohne Haken), dann Personen ohne Gruppe mit Namen; wer weiter ist, zuerst */
export function groupTaskOpen(
  config: Pick<TasksConfig, 'steps'>,
  teams: readonly (readonly number[])[],
  rows: readonly Row[],
  names: ReadonlyMap<number, string>,
): TaskOpenPerson[] {
  const count = config.steps.length;
  const open = units(config, teams, rows, names).filter((u) => u.name !== null && u.done.length < count);
  const sort = (list: Unit[]) => list.sort((a, b) => b.done.length - a.done.length || (a.group ? 0 : a.name!.localeCompare(b.name!, 'de')));
  return [...sort(open.filter((u) => u.group)), ...sort(open.filter((u) => !u.group))].map((u) => ({ name: u.name!, done: u.done.length }));
}

/* ───────────── „Wir brauchen Hilfe“ ───────────── */

/** Ruf je Aufgaben-Folie: Schlüssel (`g<Gruppe>` bzw. `p<Teilnehmer-ID>`) → seit wann (Serverzeit) */
export type TaskHelpStore = Record<string, Record<string, number>>;

/** Mit Gruppe ruft die Gruppe, sonst die Person */
export const taskHelpKey = (team: number | null, participantId: number) => (team === null ? `p${participantId}` : `g${team}`);

/** Hilfe rufen bzw. zurücknehmen; erneutes Rufen behält den ersten Zeitpunkt */
export function setTaskHelp(store: TaskHelpStore | undefined, slideId: number, key: string, on: boolean, now: number): TaskHelpStore {
  const next: TaskHelpStore = { ...store };
  const entries = { ...next[slideId] };
  if (on) entries[key] ??= now;
  else delete entries[key];
  if (Object.keys(entries).length > 0) next[slideId] = entries;
  else delete next[slideId];
  return next;
}

export interface TaskHelpEntry {
  key: string;
  /** „Gruppe 2“ bzw. Name der Person */
  label: string;
  since: number;
}

/** Wer Hilfe braucht – nur fürs Steuerpult; Gruppen, die es in der Einteilung nicht (mehr) gibt, fallen weg */
export function taskHelpList(
  entries: Record<string, number> | undefined,
  teamCount: number,
  names: ReadonlyMap<number, string>,
): TaskHelpEntry[] {
  const out: TaskHelpEntry[] = [];
  for (const [key, since] of Object.entries(entries ?? {})) {
    const n = Number(key.slice(1));
    if (!Number.isInteger(n)) continue;
    if (key.startsWith('g')) {
      if (n >= 0 && n < teamCount) out.push({ key, label: teamLabel(n), since });
    } else if (key.startsWith('p')) out.push({ key, label: names.get(n) ?? 'ohne Namen', since });
  }
  return out.sort((a, b) => a.since - b.since);
}
