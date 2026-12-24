import { currentPhase, type SlideSchedule } from './schedule.ts';
import type { SlideConfigs } from './slides.ts';
import type { Countdown } from './state.ts';

/**
 * Aufgaben-Folie: Die Unteraufgaben sind die Phasen. Gespeichert sind sie nur einmal (im
 * `config`); die Phasen leitet `taskSchedule` beim Lesen ab – so laufen Kopien, Versionen,
 * Import und Bausteine nie auseinander. „Phasen starten“, Verlängern, Überspringen, Gong und
 * Vibration funktionieren damit wie bei jeder Folie mit Phasen.
 */

/** Länge eines Phasennamens (wie `schedulePhase.label`) */
const PHASE_LABEL_MAX = 60;

function clip(label: string): string {
  return label.length <= PHASE_LABEL_MAX ? label : `${label.slice(0, PHASE_LABEL_MAX - 1).trimEnd()}…`;
}

/** Ablaufplan einer Aufgaben-Folie: Phasen aus den Unteraufgaben, Autostart aus dem gespeicherten Plan */
export function taskSchedule(config: Pick<SlideConfigs['tasks'], 'steps'>, stored: SlideSchedule | undefined): SlideSchedule {
  return {
    plannedMinutes: null,
    phases: config.steps.map((s) => ({ label: clip(s.label), minutes: s.minutes })),
    autoCountdown: stored?.autoCountdown ?? false,
  };
}

/** Geplante Minuten einer Aufgaben-Folie (Summe der Unteraufgaben) */
export const taskMinutes = (config: Pick<SlideConfigs['tasks'], 'steps'>) => config.steps.reduce((sum, s) => sum + s.minutes, 0);

/**
 * Aktuelle Unteraufgabe – nur, wenn der laufende Countdown von dieser Folie gestartet wurde
 * (ein freier Countdown oder der einer anderen Folie hebt nichts hervor). `done`: alle Phasen
 * sind abgelaufen, die letzte bleibt markiert.
 */
export function currentTaskStep(
  slideId: number,
  countdown: Countdown | null | undefined,
  now: number,
): { index: number; done: boolean } | null {
  if (!countdown || countdown.slideId !== slideId) return null;
  const phase = currentPhase(countdown, now);
  return phase ? { index: phase.index, done: phase.done } : null;
}

/** Stand des Abhakens: je Unteraufgabe die Zahl der Haken, wer alles erledigt hat */
export interface TaskProgress {
  /** Personen mit Haken je Unteraufgabe */
  steps: number[];
  /** Namen derer, die alle Unteraufgaben abgehakt haben – zuletzt fertig geworden zuerst (`latestFirst`) */
  finished: string[];
  /** Fertige ohne Namen */
  finishedUnnamed: number;
  /** Mindestens ein Haken, aber noch nicht fertig */
  working: number;
}

/** Zuletzt fertig geworden zuerst; ohne Zeitpunkt (Archiv, Protokoll) alphabetisch */
export const latestFirst = (a: { name: string; at?: number }, b: { name: string; at?: number }) =>
  (b.at ?? 0) - (a.at ?? 0) || a.name.localeCompare(b.name, 'de');

/** Fortschritt aus den Antworten der Folie (Haken auf nicht mehr vorhandenen Unteraufgaben zählen nicht) */
export function taskProgress(
  config: Pick<SlideConfigs['tasks'], 'steps'>,
  rows: readonly { participantId: number; payload: unknown; at?: number }[],
  names: ReadonlyMap<number, string>,
): TaskProgress {
  const count = config.steps.length;
  const steps = Array.from({ length: count }, () => 0);
  // Haken auf gelöschten Unteraufgaben zählen nicht
  const finished: { name: string; at?: number }[] = [];
  let finishedUnnamed = 0;
  let working = 0;
  for (const r of rows) {
    const done = new Set(
      ((r.payload as { done?: unknown }).done as number[] | undefined)?.filter((i) => Number.isInteger(i) && i >= 0 && i < count),
    );
    for (const i of done) steps[i]!++;
    if (done.size === count) {
      const name = names.get(r.participantId);
      if (name === undefined) finishedUnnamed++;
      else finished.push({ name, at: r.at });
    } else if (done.size > 0) working++;
  }
  return { steps, finished: finished.sort(latestFirst).map((f) => f.name), finishedUnnamed, working };
}

/** Wer alle Unteraufgaben abgehakt hat (Teilnehmer-IDs) */
export function finishedIds(
  config: Pick<SlideConfigs['tasks'], 'steps'>,
  rows: readonly { participantId: number; payload: unknown }[],
): Set<number> {
  const count = config.steps.length;
  const out = new Set<number>();
  for (const r of rows) {
    const done = new Set(
      ((r.payload as { done?: unknown }).done as number[] | undefined)?.filter((i) => Number.isInteger(i) && i >= 0 && i < count),
    );
    if (done.size === count) out.add(r.participantId);
  }
  return out;
}

/** Gruppeneinteilung gilt auf dieser Folie – fehlt das Feld (ältere Folien, Configs ungeparst aus der DB), ja */
export const usesGroups = (config: Pick<SlideConfigs['tasks'], 'groups'>) => config.groups !== false;

/**
 * Aufgabe einer Gruppe (reihum); `null` ohne Gruppenaufgaben oder ohne Gruppe. Mit `rotate`
 * (Stationen) wechselt sie mit jeder Unteraufgabe: Gruppe i hat in Unteraufgabe s
 * `groupTasks[(i + s) % n]` – vor dem Start der Phasen gilt Unteraufgabe 0.
 */
export function groupTask(
  config: Pick<SlideConfigs['tasks'], 'groupTasks'> & { rotate?: boolean },
  teamIndex: number | null,
  step = 0,
): string | null {
  const n = config.groupTasks.length;
  if (teamIndex === null || n === 0) return null;
  return config.groupTasks[(teamIndex + (config.rotate === true ? step : 0)) % n] ?? null;
}

/** Gruppe, in der alle (mit Namen) fertig sind */
export const isGroupDone = (g: { members: readonly string[]; finished: number }) => g.members.length > 0 && g.finished >= g.members.length;

/** Noch arbeitende Gruppen zuerst, sonst in ihrer Reihenfolge – auf Beamer und im Steuerpult */
export function openGroupsFirst<G extends { members: readonly string[]; finished: number }>(groups: readonly G[]): G[] {
  return [...groups.filter((g) => !isGroupDone(g)), ...groups.filter(isGroupDone)];
}

/** Noch nicht fertig: alle mit Namen, die nicht alle Unteraufgaben abgehakt haben (nur fürs Steuerpult) */
export interface TaskOpenPerson {
  name: string;
  /** Abgehakte Unteraufgaben */
  done: number;
}

/** Wer weiter ist, zuerst; bei Gleichstand alphabetisch. Auch Personen ganz ohne Haken. */
export function taskOpen(
  config: Pick<SlideConfigs['tasks'], 'steps'>,
  rows: readonly { participantId: number; payload: unknown }[],
  names: ReadonlyMap<number, string>,
): TaskOpenPerson[] {
  const count = config.steps.length;
  const doneOf = new Map<number, number>();
  for (const r of rows) {
    const done = new Set(
      ((r.payload as { done?: unknown }).done as number[] | undefined)?.filter((i) => Number.isInteger(i) && i >= 0 && i < count),
    );
    doneOf.set(r.participantId, done.size);
  }
  const out: TaskOpenPerson[] = [];
  for (const [id, name] of names) {
    const done = doneOf.get(id) ?? 0;
    if (done < count) out.push({ name, done });
  }
  return out.sort((a, b) => b.done - a.done || a.name.localeCompare(b.name, 'de'));
}
