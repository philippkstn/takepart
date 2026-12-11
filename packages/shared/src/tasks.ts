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

/** Aufgabe einer Gruppe (reihum); `null` ohne Gruppenaufgaben oder ohne Gruppe */
export function groupTask(config: Pick<SlideConfigs['tasks'], 'groupTasks'>, teamIndex: number | null): string | null {
  if (teamIndex === null || config.groupTasks.length === 0) return null;
  return config.groupTasks[teamIndex % config.groupTasks.length] ?? null;
}
