import { assignmentAt, teamIndexOf } from './breakout.ts';
import type { TaskAudience } from './downloads.ts';
import { currentPhase } from './schedule.ts';
import type { Slide, SlideConfigs } from './slides.ts';
import type { Countdown, RunState } from './state.ts';
import { currentTaskStep, groupTask, usesGroups } from './tasks.ts';

/**
 * Aufgaben-Folie mit Gruppen: Rollen, Rotation (Stationen), Treffpunkte und wer auf welche
 * Unterlagen schaut. Alles abgeleitet, nichts gespeichert – Rollen ergeben sich aus Folie,
 * Gruppe und Mitgliedern, die aktuelle Station aus dem Countdown (`currentTaskStep`).
 */

/** Vorschlag im Editor */
export const DEFAULT_TASK_ROLES = ['Moderation', 'Zeit', 'Protokoll', 'Präsentation'];

/** Aufgabe der Gruppe in der nächsten Unteraufgabe – nur bei Rotation, nicht nach der letzten, nicht wenn sie gleich bleibt */
export function nextGroupTask(
  config: Pick<SlideConfigs['tasks'], 'groupTasks' | 'steps'> & { rotate?: boolean },
  teamIndex: number | null,
  step: number,
): string | null {
  if (config.rotate !== true || config.groupTasks.length < 2 || step + 1 >= config.steps.length) return null;
  const next = groupTask(config, teamIndex, step + 1);
  return next === groupTask(config, teamIndex, step) ? null : next;
}

/** Versatz der Rollen je Folie und Gruppe – so hat niemand auf jeder Folie dieselbe Rolle */
export function roleSeed(slideId: number, teamIndex: number): number {
  let h = Math.imul(slideId ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(teamIndex + 1, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Rollen einer Gruppe, deterministisch (nichts gespeichert). Mitglieder nach ID geordnet
 * (unabhängig von der Reihenfolge der Einteilung), Rolle j geht an Mitglied (j + Versatz) mod m:
 * mehr Mitglieder als Rollen → der Rest hat keine; weniger → Rollen werden gebündelt, keine
 * bleibt unbesetzt. Ein Nachzügler kann die Verteilung seiner Gruppe verschieben.
 * Nur Personen mit Namen übergeben – ohne Namen könnte niemand sie ansprechen.
 */
export function taskRoles(roles: readonly string[], memberIds: readonly number[], seed: number): Map<number, string[]> {
  const ids = [...new Set(memberIds)].sort((a, b) => a - b);
  const map = new Map<number, string[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return map;
  const offset = seed % ids.length;
  roles.forEach((role, j) => map.get(ids[(j + offset) % ids.length]!)!.push(role));
  return map;
}

/** Treffpunkt einer Gruppe (reihum wie die Aufgaben); null ohne Treffpunkte oder ohne Gruppe */
export function groupPlace(config: Partial<Pick<SlideConfigs['tasks'], 'places'>>, teamIndex: number | null): string | null {
  const places = config.places ?? [];
  if (teamIndex === null || places.length === 0) return null;
  return places[teamIndex % places.length] ?? null;
}

/** Adresse, wenn der ganze Treffpunkt ein http(s)-Link ist (Teams, Zoom) – nur dann klickbar */
export function placeUrl(place: string): string | null {
  const text = place.trim();
  // Ganze Adresse mit Host, kein Leerraum – `javascript:`, `data:` & Co. fallen hier schon heraus
  return /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(text) ? text : null;
}

/**
 * Wer schaut auf die Aufgaben-Folie an `slideIndex`: Gruppe aus der letzten Einteilung davor
 * (wie `taskGroupsView`), erreichte Unteraufgabe aus dem Countdown dieser Folie. Liegt die
 * Folie hinter der aktuellen, gelten alle Unteraufgaben als erreicht.
 */
export function taskAudienceAt(
  slides: readonly Pick<Slide, 'id' | 'type' | 'config'>[],
  slideIndex: number,
  state: Pick<RunState, 'teams' | 'countdown' | 'slideId'>,
  participantId: number | null,
  now: number,
): TaskAudience {
  const slide = slides[slideIndex];
  if (!slide || slide.type !== 'tasks') return { groups: false, team: null, step: null };
  const assignment = usesGroups(slide.config as SlideConfigs['tasks']) ? assignmentAt([...slides], slideIndex, state.teams) : null;
  const team = assignment && participantId !== null ? teamIndexOf(assignment, participantId) : null;
  const current = slides.findIndex((s) => s.id === state.slideId);
  const step = current > slideIndex ? Number.POSITIVE_INFINITY : (currentTaskStep(slide.id, state.countdown, now)?.index ?? null);
  return { groups: assignment !== null, team, step };
}

/**
 * Beginn der nächsten Unteraufgabe (zum Aufwecken der Ansichten); null nach der letzten
 * und in einer offenen Unteraufgabe – die endet nur mit `countdown-skip`, und der
 * Befehl benachrichtigt ohnehin (`endsAt` ist dort `Infinity`).
 */
export function nextTaskStepAt(countdown: Countdown | null | undefined, now: number): number | null {
  const phase = currentPhase(countdown, now);
  if (!phase || phase.open || phase.index >= phase.count - 1) return null;
  return phase.endsAt;
}
