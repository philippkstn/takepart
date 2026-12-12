import { z } from 'zod';
import type { Countdown, CountdownPhase } from './state.ts';

/* ───────────── Soll-Zeiten, Ablaufplan und Phasen-Countdown ─────────────
 * Je Folie optional: geplante Dauer, eine Phasenfolge für den Countdown und ob
 * der Countdown beim Betreten der Folie startet. Liegt in eigenen Spalten an
 * `slides` (nicht im typabhängigen config) und erreicht nur Editor und Host.
 */

export const MAX_PHASES = 8;
export const MAX_PLANNED_MINUTES = 600;
/** Höchstdauer eines Countdowns (wie beim einfachen Countdown) */
export const MAX_COUNTDOWN_SECONDS = 4 * 3600;

export const schedulePhase = z.object({
  /** Leer erlaubt – dann heißt sie „Phase n“ */
  label: z.string().trim().max(60, 'Höchstens 60 Zeichen'),
  minutes: z.number().int('Bitte ganze Minuten').min(1, 'Mindestens 1 Minute').max(240, 'Höchstens 240 Minuten'),
});
export type SchedulePhase = z.infer<typeof schedulePhase>;

export const schedulePhases = z
  .array(schedulePhase)
  .max(MAX_PHASES, `Höchstens ${MAX_PHASES} Phasen`)
  .refine((phases) => phases.reduce((sum, p) => sum + p.minutes, 0) * 60 <= MAX_COUNTDOWN_SECONDS, 'Höchstens 4 Stunden insgesamt');

export const plannedMinutes = z.number().int().min(1).max(MAX_PLANNED_MINUTES).nullable();

/** Änderungen über PATCH /api/slides/:id – alle Felder optional */
export const scheduleInput = z.object({
  plannedMinutes: plannedMinutes.optional(),
  phases: schedulePhases.optional(),
  autoCountdown: z.boolean().optional(),
});

export interface SlideSchedule {
  plannedMinutes: number | null;
  phases: SchedulePhase[];
  autoCountdown: boolean;
}

export const EMPTY_SCHEDULE: SlideSchedule = { plannedMinutes: null, phases: [], autoCountdown: false };

export function isEmptySchedule(s: SlideSchedule): boolean {
  return s.plannedMinutes === null && s.phases.length === 0 && !s.autoCountdown;
}

export function phaseLabel(label: string, index: number): string {
  return label.trim() || `Phase ${index + 1}`;
}

/**
 * Countdown, den eine Folie startet: ihre Phasen (falls vorhanden), sonst ihre
 * Soll-Dauer, sonst keiner.
 */
export function scheduleCountdown(schedule: SlideSchedule | undefined, now: number, slideId?: number): Countdown | null {
  if (!schedule) return null;
  const origin = slideId === undefined ? {} : { slideId };
  if (schedule.phases.length > 0) {
    // 0 Minuten gibt es nur bei Aufgaben-Folien: Phase ohne feste Zeit
    const phases: CountdownPhase[] = schedule.phases.map((p, i) =>
      p.minutes > 0
        ? { label: phaseLabel(p.label, i), seconds: p.minutes * 60 }
        : { label: phaseLabel(p.label, i), seconds: 0, open: true },
    );
    const seconds = Math.min(
      MAX_COUNTDOWN_SECONDS,
      phases.reduce((sum, p) => sum + p.seconds, 0),
    );
    return { endsAt: now + seconds * 1000, seconds, phases, ...origin };
  }
  if (schedule.plannedMinutes !== null) {
    const seconds = Math.min(MAX_COUNTDOWN_SECONDS, schedule.plannedMinutes * 60);
    return { endsAt: now + seconds * 1000, seconds, ...origin };
  }
  return null;
}

export interface PhaseInfo {
  /** 0-basiert; nach Ablauf die letzte Phase */
  index: number;
  count: number;
  label: string;
  /** Ende der aktuellen Phase (Serverzeit, ms); bei einer offenen Phase `Infinity` */
  endsAt: number;
  /** Dauer der aktuellen Phase in Sekunden – für den Fortschritt (offen: 0) */
  seconds: number;
  next: CountdownPhase | null;
  /** Ohne feste Zeit: läuft, bis die Moderation weiterschaltet */
  open: boolean;
  /** Alle Phasen sind abgelaufen */
  done: boolean;
}

/**
 * Aktuelle Phase eines Countdowns – rein aus Startzeit (`endsAt - seconds`) und
 * Phasendauern berechnet, damit kein Server-Timer laufen muss. An einer Grenze
 * gilt schon die nächste Phase. Eine erreichte offene Phase bleibt aktuell, egal wie
 * spät es ist (die Phasen danach haben noch keinen Zeitpunkt). Ohne Phasen: null.
 */
export function currentPhase(countdown: Countdown | null | undefined, now: number): PhaseInfo | null {
  const phases = countdown?.phases;
  if (!countdown || !phases || phases.length === 0) return null;
  let end = countdown.endsAt - countdown.seconds * 1000;
  for (const [index, phase] of phases.entries()) {
    const base = { index, count: phases.length, label: phase.label, next: phases[index + 1] ?? null };
    if (phase.open) return { ...base, endsAt: Infinity, seconds: 0, open: true, done: false };
    end += phase.seconds * 1000;
    const last = index === phases.length - 1;
    if (now < end || last) {
      return {
        ...base,
        endsAt: last ? countdown.endsAt : end,
        seconds: phase.seconds,
        open: false,
        done: now >= countdown.endsAt,
      };
    }
  }
  return null;
}

/** Ab einer Minute Restzeit warnen (nur bei Phasen bzw. Countdowns, die länger dauern) */
export const COUNTDOWN_WARNING_MS = 60_000;

export interface CountdownStatus {
  phase: PhaseInfo | null;
  /** Index der aktuellen Phase (ohne Phasen 0) */
  index: number;
  /** Restzeit der aktuellen Phase bzw. des Countdowns; null in einer offenen Phase */
  left: number | null;
  /** Abgelaufen – in einer offenen Phase nie */
  done: boolean;
  /** Letzte Minute der aktuellen Phase bzw. des Countdowns */
  warn: boolean;
}

/** Stand eines Countdowns für Anzeige, Hinweise und Töne – ein offener Abschnitt läuft nie ab */
export function countdownStatus(countdown: Countdown, now: number): CountdownStatus {
  const phase = currentPhase(countdown, now);
  if (phase?.open) return { phase, index: phase.index, left: null, done: false, warn: false };
  const done = phase ? phase.done : now >= countdown.endsAt;
  const left = done ? 0 : Math.max(0, (phase ? phase.endsAt : countdown.endsAt) - now);
  const seconds = phase ? phase.seconds : countdown.seconds;
  return {
    phase,
    index: phase?.index ?? 0,
    left,
    done,
    warn: !done && seconds * 1000 > COUNTDOWN_WARNING_MS && left <= COUNTDOWN_WARNING_MS,
  };
}

/**
 * Countdown um `seconds` verlängern – bei Phasen die aktuelle Phase. Ist er schon
 * abgelaufen, endet er `seconds` nach jetzt. Eine offene Phase hat kein Ende zum
 * Verlängern – dann bleibt alles, wie es ist.
 */
export function extendCountdown(countdown: Countdown, seconds: number, now: number): Countdown {
  const current = currentPhase(countdown, now);
  if (current?.open) return countdown;
  const overdue = Math.max(0, Math.ceil((now - countdown.endsAt) / 1000));
  const delta = Math.min(seconds + overdue, Math.max(0, MAX_COUNTDOWN_SECONDS - countdown.seconds));
  const next: Countdown = { ...countdown, endsAt: countdown.endsAt + delta * 1000, seconds: countdown.seconds + delta };
  if (countdown.phases && countdown.phases.length > 0) {
    const index = current!.index;
    next.phases = countdown.phases.map((p, i) => (i === index ? { ...p, seconds: p.seconds + delta } : p));
  }
  return next;
}

/**
 * Zur nächsten Phase springen: die ganze Zeitleiste rückt um die Restzeit der
 * aktuellen Phase vor (Phasen bleiben gleich, abgeleitet wird wie immer aus
 * Startzeit und Dauern). In der letzten Phase endet der Countdown jetzt.
 * Eine offene Phase wird geschlossen: Die verstrichene Zeit wird ihre feste Dauer,
 * die nächste Phase beginnt genau jetzt (Start + Dauern bleibt die einzige Quelle).
 */
export function skipPhase(countdown: Countdown, now: number): Countdown {
  const info = currentPhase(countdown, now);
  if (info?.open) {
    const phases = countdown.phases!;
    const start = countdown.endsAt - countdown.seconds * 1000;
    const phaseStart = start + phases.slice(0, info.index).reduce((sum, p) => sum + p.seconds * 1000, 0);
    const elapsed = Math.max(0, Math.floor((now - phaseStart) / 1000));
    const after = phases.slice(info.index + 1).reduce((sum, p) => sum + p.seconds, 0);
    return {
      ...countdown,
      phases: phases.map((p, i) => (i === info.index ? { label: p.label, seconds: elapsed } : p)),
      seconds: countdown.seconds + elapsed,
      // Die nächste Phase beginnt jetzt; offene Phasen danach zählen (noch) mit 0
      endsAt: now + after * 1000,
    };
  }
  if (!info || info.done) return { ...countdown, endsAt: Math.min(countdown.endsAt, now) };
  const remaining = Math.max(0, info.endsAt - now);
  return { ...countdown, endsAt: countdown.endsAt - remaining };
}

/* ───────────── Ablaufplan: Soll/Ist ───────────── */

export interface PlanStatus {
  /** Geplante Minuten aller Folien vor der aktuellen */
  before: number;
  /** Geplante Minuten bis einschließlich der aktuellen Folie */
  through: number;
  /** Positiv: vor dem Plan, negativ: hinter dem Plan (ganze Minuten) */
  delta: number;
}

/**
 * Soll/Ist-Abgleich. Wer vor dem geplanten Beginn der aktuellen Folie dort ist,
 * liegt vor dem Plan; wer länger braucht als bis zu ihrem geplanten Ende
 * (Summe bis einschließlich), dahinter; dazwischen im Plan.
 */
export function planStatus(planned: (number | null)[], currentIndex: number, elapsedMs: number): PlanStatus {
  const sum = (to: number) => planned.slice(0, Math.max(0, to)).reduce<number>((acc, m) => acc + (m ?? 0), 0);
  const before = sum(currentIndex);
  const through = currentIndex >= 0 ? sum(currentIndex + 1) : 0;
  const elapsed = elapsedMs / 60000;
  let delta = 0;
  if (elapsed < before) delta = Math.floor(before - elapsed);
  else if (elapsed > through) delta = -Math.floor(elapsed - through);
  return { before, through, delta };
}

export function formatPlanDelta(delta: number): string {
  if (delta === 0) return 'im Plan';
  return `${Math.abs(delta)} Min. ${delta > 0 ? 'vor' : 'hinter'} Plan`;
}

/** Summe der geplanten Minuten */
export function plannedTotal(planned: (number | null)[]): number {
  return planned.reduce<number>((acc, m) => acc + (m ?? 0), 0);
}

/** Geplante Dauer einer Folie: Soll-Dauer, sonst Summe ihrer Phasen */
export function slidePlannedMinutes(schedule: SlideSchedule | undefined): number | null {
  if (!schedule) return null;
  if (schedule.plannedMinutes !== null) return schedule.plannedMinutes;
  const phases = schedule.phases.reduce((acc, p) => acc + p.minutes, 0);
  return phases > 0 ? phases : null;
}
