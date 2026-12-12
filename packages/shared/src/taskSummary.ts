import type { SlideConfigs } from './slides.ts';
import { finishedIds, groupTask, taskProgress } from './tasks.ts';
import { teamLabel } from './breakout.ts';
import { groupChecks } from './taskChecks.ts';
import { roleSeed, taskRoles } from './taskGroups.ts';

/**
 * Aufgaben-Folie nach der Durchführung (Archiv, Fotoprotokoll, Freigabe): Was war die
 * Aufgabe, wer war in welcher Gruppe, wie weit kamen alle. Configs kommen ungeparst aus
 * der Datenbank – Felder, die ältere Folien nicht haben, werden mit ihrem Standard gelesen.
 * Unterlagen nur mit Namen bzw. Bezeichnung (Kennungen und Adressen sind Zugriffsrechte).
 */

type Tasks = SlideConfigs['tasks'];
export type TaskSummaryConfig = Pick<Tasks, 'title' | 'body' | 'steps'> &
  Partial<Pick<Tasks, 'groups' | 'groupTasks' | 'rotate' | 'places' | 'roles' | 'checkable' | 'doneBy' | 'files' | 'links' | 'targets'>>;

export interface TaskSummaryGroup {
  name: string;
  /** Namen der Mitglieder (alphabetisch); leer im geteilten Protokoll ohne Namen */
  members: string[];
  /** Rollen je Mitglied (gleiche Reihenfolge wie `members`); fehlt ohne Rollen und im Protokoll ohne Namen */
  memberRoles?: string[][];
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
  /** `done`: Personen (bei `byGroup` Gruppen) mit Haken; `null` ohne Abhaken */
  steps: { label: string; minutes: number; done: number | null }[];
  checkable: boolean;
  /** Die Gruppe meldete gemeinsam fertig: `finished` nennt Gruppen, `steps[].done` zählt Gruppen */
  byGroup: boolean;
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
  const tasks = { groupTasks: config.groupTasks ?? [], rotate: config.rotate === true };
  if (tasks.groupTasks.length === 0) return [];
  if (!tasks.rotate) return [groupTask(tasks, teamIndex)!];
  return config.steps.map((_, step) => groupTask(tasks, teamIndex, step)!);
}

export function taskSummary(
  config: TaskSummaryConfig,
  /** Einteilung der letzten „Gruppen bilden“-Folie davor (Teilnehmer-IDs je Gruppe) */
  assignment: readonly (readonly number[])[] | null,
  rows: readonly { participantId: number; payload: unknown }[],
  names: ReadonlyMap<number, string>,
  /** Folie – bestimmt die Rollenverteilung (`roleSeed`) wie während der Durchführung */
  { slideId = 0 }: { slideId?: number } = {},
): TaskSummary {
  const checkable = config.checkable !== false;
  const counted = checkable ? rows : [];
  const withGroups = config.groups !== false && !!assignment && assignment.length > 0;
  // wie `taskDoneByGroup`: nur mit Gruppen und Einteilung
  const byGroup = checkable && withGroups && (config.doneBy ?? 'person') === 'group';
  const progress = taskProgress(config, counted, names);
  const done = finishedIds(config, counted);
  // Fertig je Gruppe: Stand der Gruppe = alles, was irgendein Mitglied abgehakt hat
  const groupDone = byGroup ? assignment!.map((ids) => groupChecks(config, ids, counted)) : null;
  const places = config.places ?? [];
  const roles = config.roles ?? [];
  const byName = (a: number, b: number) => names.get(a)!.localeCompare(names.get(b)!, 'de');
  const groups = withGroups
    ? assignment!.map((ids, i) => {
        const named = ids.filter((id) => names.has(id)).sort(byName);
        const roleMap = roles.length > 0 ? taskRoles(roles, named, roleSeed(slideId, i)) : null;
        return {
          name: teamLabel(i),
          members: named.map((id) => names.get(id)!),
          ...(roleMap ? { memberRoles: named.map((id) => roleMap.get(id) ?? []) } : {}),
          tasks: taskStations(config, i),
          place: places.length > 0 ? places[i % places.length]! : null,
          finished: groupDone ? (groupDone[i]!.length >= config.steps.length ? ids.length : 0) : ids.filter((id) => done.has(id)).length,
        };
      })
    : null;
  return {
    title: config.title,
    body: config.body,
    steps: config.steps.map((s, i) => ({
      label: s.label,
      minutes: s.minutes,
      done: !checkable ? null : groupDone ? groupDone.filter((d) => d.includes(i)).length : progress.steps[i]!,
    })),
    checkable,
    byGroup,
    rotate: !!config.rotate,
    groups,
    finished: groupDone ? groupDone.flatMap((d, i) => (d.length >= config.steps.length ? [teamLabel(i)] : [])) : progress.finished,
    finishedUnnamed: groupDone ? 0 : progress.finishedUnnamed,
    materials: [...(config.files ?? []).map((f) => f.name), ...(config.links ?? []).map((l) => l.label)],
  };
}

/** Für das geteilte Protokoll mit „Namen weglassen“: Namen raus, Zahlen bleiben */
export function anonymousTaskSummary(summary: TaskSummary): TaskSummary {
  return {
    ...summary,
    groups: summary.groups?.map(({ memberRoles: _roles, ...g }) => ({ ...g, members: [], size: g.members.length })) ?? null,
    // Gruppennamen („Gruppe 2“) sind keine Personennamen
    finished: summary.byGroup ? summary.finished : [],
    finishedUnnamed: summary.byGroup ? summary.finishedUnnamed : summary.finishedUnnamed + summary.finished.length,
  };
}
