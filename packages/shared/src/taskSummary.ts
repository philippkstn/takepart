import type { SlideConfigs } from './slides.ts';
import { finishedIds, taskProgress } from './tasks.ts';
import { teamLabel } from './breakout.ts';

/**
 * Aufgaben-Folie nach der Durchführung (Archiv, Fotoprotokoll, Freigabe): Was war die
 * Aufgabe, wer war in welcher Gruppe, wie weit kamen alle. Configs kommen ungeparst aus
 * der Datenbank – Felder, die ältere Folien nicht haben, werden mit ihrem Standard gelesen.
 * Unterlagen nur mit Namen bzw. Bezeichnung (Kennungen und Adressen sind Zugriffsrechte).
 */

type Tasks = SlideConfigs['tasks'];
export type TaskSummaryConfig = Pick<Tasks, 'title' | 'body' | 'steps'> &
  Partial<Pick<Tasks, 'groups' | 'groupTasks' | 'rotate' | 'places' | 'checkable' | 'files' | 'links' | 'targets'>>;

export interface TaskSummaryGroup {
  name: string;
  /** Namen der Mitglieder (alphabetisch); leer im geteilten Protokoll ohne Namen */
  members: string[];
  /** Nur ohne Namen: Zahl der Mitglieder mit Namen */
  size?: number;
  /** Aufgabe der Gruppe; bei Stationen die Folge je Unteraufgabe */
  tasks: string[];
  /** Treffpunkt (Raum oder Link) – nur als Text */
  place: string | null;
  /** Mitglieder (auch ohne Namen), die alles abgehakt haben */
  finished: number;
}

export interface TaskSummary {
  title: string;
  body: string;
  /** `done`: Personen mit Haken; `null` ohne Abhaken */
  steps: { label: string; minutes: number; done: number | null }[];
  checkable: boolean;
  rotate: boolean;
  /** Gruppen der Einteilung davor; `null` bei Einzelarbeit oder ohne Einteilung */
  groups: TaskSummaryGroup[] | null;
  finished: string[];
  finishedUnnamed: number;
  /** Dateinamen und Link-Bezeichnungen */
  materials: string[];
}

/**
 * Aufgaben einer Gruppe: ohne Stationen die eine (reihum), mit Stationen je Unteraufgabe
 * die nächste – Gruppe i beginnt bei Aufgabe i und wechselt mit jeder Unteraufgabe weiter.
 */
export function taskStations(config: Pick<TaskSummaryConfig, 'steps' | 'groupTasks' | 'rotate'>, teamIndex: number): string[] {
  const tasks = config.groupTasks ?? [];
  if (tasks.length === 0) return [];
  if (!config.rotate) return [tasks[teamIndex % tasks.length]!];
  return config.steps.map((_, step) => tasks[(teamIndex + step) % tasks.length]!);
}

export function taskSummary(
  config: TaskSummaryConfig,
  /** Einteilung der letzten „Gruppen bilden“-Folie davor (Teilnehmer-IDs je Gruppe) */
  assignment: readonly (readonly number[])[] | null,
  rows: readonly { participantId: number; payload: unknown }[],
  names: ReadonlyMap<number, string>,
): TaskSummary {
  const checkable = config.checkable !== false;
  const counted = checkable ? rows : [];
  const progress = taskProgress(config, counted, names);
  const done = finishedIds(config, counted);
  const places = config.places ?? [];
  const groups =
    config.groups !== false && assignment && assignment.length > 0
      ? assignment.map((ids, i) => ({
          name: teamLabel(i),
          members: ids.flatMap((id) => names.get(id) ?? []).sort((a, b) => a.localeCompare(b, 'de')),
          tasks: taskStations(config, i),
          place: places.length > 0 ? places[i % places.length]! : null,
          finished: ids.filter((id) => done.has(id)).length,
        }))
      : null;
  return {
    title: config.title,
    body: config.body,
    steps: config.steps.map((s, i) => ({ label: s.label, minutes: s.minutes, done: checkable ? progress.steps[i]! : null })),
    checkable,
    rotate: !!config.rotate,
    groups,
    finished: progress.finished,
    finishedUnnamed: progress.finishedUnnamed,
    materials: [...(config.files ?? []).map((f) => f.name), ...(config.links ?? []).map((l) => l.label)],
  };
}

/** Für das geteilte Protokoll mit „Namen weglassen“: Namen raus, Zahlen bleiben */
export function anonymousTaskSummary(summary: TaskSummary): TaskSummary {
  return {
    ...summary,
    groups: summary.groups?.map((g) => ({ ...g, members: [], size: g.members.length })) ?? null,
    finished: [],
    finishedUnnamed: summary.finishedUnnamed + summary.finished.length,
  };
}
