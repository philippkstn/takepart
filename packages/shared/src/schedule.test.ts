import { describe, expect, it } from 'vitest';
import {
  countdownStatus,
  currentPhase,
  extendCountdown,
  skipPhase,
  formatPlanDelta,
  planStatus,
  scheduleCountdown,
  schedulePhases,
  slidePlannedMinutes,
  type Countdown,
} from './index.ts';

const MIN = 60_000;
// Paararbeit: 15 Min. Gespräch – Rollenwechsel 15 Min. – 10 Min. allein Karten schreiben
const pairWork = {
  plannedMinutes: null,
  autoCountdown: false,
  phases: [
    { label: 'Gespräch', minutes: 15 },
    { label: 'Rollenwechsel', minutes: 15 },
    { label: '', minutes: 10 },
  ],
};

describe('Phasen-Countdown', () => {
  const start = 1_000_000;
  const cd = scheduleCountdown(pairWork, start)!;

  it('baut den Countdown aus den Phasen (Summe, Bezeichnung „Phase n“ als Ersatz)', () => {
    expect(cd.seconds).toBe(40 * 60);
    expect(cd.endsAt).toBe(start + 40 * MIN);
    expect(cd.phases!.map((p) => p.label)).toEqual(['Gespräch', 'Rollenwechsel', 'Phase 3']);
  });

  it('leitet die aktuelle Phase aus der Zeit ab', () => {
    expect(currentPhase(cd, start)).toMatchObject({ index: 0, label: 'Gespräch', endsAt: start + 15 * MIN, done: false });
    expect(currentPhase(cd, start + 15 * MIN - 1)!.index).toBe(0);
    // An der Grenze gilt schon die nächste Phase
    const second = currentPhase(cd, start + 15 * MIN)!;
    expect(second).toMatchObject({ index: 1, count: 3, label: 'Rollenwechsel', endsAt: start + 30 * MIN, seconds: 900 });
    expect(second.next).toEqual({ label: 'Phase 3', seconds: 600 });
    expect(currentPhase(cd, start + 35 * MIN)).toMatchObject({ index: 2, next: null, done: false });
    // Nach Ablauf: letzte Phase, erledigt
    expect(currentPhase(cd, start + 50 * MIN)).toMatchObject({ index: 2, done: true, endsAt: start + 40 * MIN });
  });

  it('ohne Phasen gibt es keine Phase, Soll-Dauer startet einen einfachen Countdown', () => {
    const simple = scheduleCountdown({ plannedMinutes: 5, phases: [], autoCountdown: true }, start)!;
    expect(simple).toEqual({ endsAt: start + 5 * MIN, seconds: 300 });
    expect(currentPhase(simple, start)).toBeNull();
    expect(scheduleCountdown({ plannedMinutes: null, phases: [], autoCountdown: true }, start)).toBeNull();
  });

  it('verlängert die aktuelle Phase', () => {
    const longer = extendCountdown(cd, 60, start + 20 * MIN);
    expect(longer.seconds).toBe(41 * 60);
    expect(longer.phases!.map((p) => p.seconds)).toEqual([900, 960, 600]);
    expect(currentPhase(longer, start + 30 * MIN)!.index).toBe(1);
    expect(currentPhase(longer, start + 31 * MIN)!.index).toBe(2);
  });

  it('springt zur nächsten Phase und beendet in der letzten den Countdown', () => {
    // 5 Minuten in Phase 1 (15 Min.): 10 Minuten Rest werden übersprungen
    const skipped = skipPhase(cd, start + 5 * MIN);
    expect(skipped.phases).toEqual(cd.phases);
    expect(skipped.endsAt).toBe(cd.endsAt - 10 * MIN);
    expect(currentPhase(skipped, start + 5 * MIN)).toMatchObject({ index: 1, endsAt: start + 20 * MIN });
    const last = skipPhase(skipPhase(skipped, start + 5 * MIN), start + 5 * MIN);
    expect(currentPhase(last, start + 5 * MIN)).toMatchObject({ index: 2, done: true });
    expect(last.endsAt).toBe(start + 5 * MIN);
  });

  it('verlängert einen abgelaufenen Countdown ab jetzt', () => {
    const simple: Countdown = { endsAt: start, seconds: 60 };
    const later = extendCountdown(simple, 60, start + 30_000);
    expect(later.endsAt).toBe(start + 90_000);
  });

  it('prüft Phasen: höchstens 8, ganze Minuten, Bezeichnung höchstens 60 Zeichen', () => {
    expect(schedulePhases.safeParse(Array.from({ length: 9 }, () => ({ label: 'x', minutes: 1 }))).success).toBe(false);
    expect(schedulePhases.safeParse([{ label: 'x', minutes: 1.5 }]).success).toBe(false);
    expect(schedulePhases.safeParse([{ label: 'x'.repeat(61), minutes: 1 }]).success).toBe(false);
    expect(schedulePhases.safeParse(pairWork.phases).success).toBe(true);
  });
});

describe('Ablaufplan', () => {
  const planned = [5, null, 10, 20];

  it('vor, im und hinter dem Plan', () => {
    // Folie 3 (Index 2) beginnt laut Plan nach 5 Min. und endet nach 15 Min.
    expect(planStatus(planned, 2, 2 * MIN)).toEqual({ before: 5, through: 15, delta: 3 });
    expect(planStatus(planned, 2, 10 * MIN).delta).toBe(0);
    expect(planStatus(planned, 2, 23.5 * MIN).delta).toBe(-8);
    expect(formatPlanDelta(3)).toBe('3 Min. vor Plan');
    expect(formatPlanDelta(-8)).toBe('8 Min. hinter Plan');
    expect(formatPlanDelta(0)).toBe('im Plan');
  });

  it('geplante Dauer einer Folie: Soll-Dauer, sonst Summe der Phasen', () => {
    expect(slidePlannedMinutes(pairWork)).toBe(40);
    expect(slidePlannedMinutes({ ...pairWork, plannedMinutes: 45 })).toBe(45);
    expect(slidePlannedMinutes(undefined)).toBeNull();
  });
});

describe('Phasen ohne feste Zeit (offen)', () => {
  const start = 2_000_000;
  // Nur Aufgaben-Folien kennen 0 Minuten (= offen); `schedulePhases` lehnt sie ab
  const plan = (...minutes: number[]) => ({
    plannedMinutes: null,
    autoCountdown: false,
    phases: minutes.map((m, i) => ({ label: `S${i + 1}`, minutes: m })),
  });

  it('kennzeichnet offene Phasen ausdrücklich, ohne Zeit in der Summe', () => {
    const cd = scheduleCountdown(plan(5, 0, 10), start)!;
    expect(cd.phases!.map((p) => p.open ?? false)).toEqual([false, true, false]);
    expect(cd.seconds).toBe(15 * 60);
    // Für alle anderen Folien bleibt es bei mindestens einer Minute je Phase
    expect(schedulePhases.safeParse([{ label: 'x', minutes: 0 }]).success).toBe(false);
    // Offene Phasen zählen nicht zur geplanten Dauer
    expect(slidePlannedMinutes(plan(5, 0, 10))).toBe(15);
  });

  it('läuft feste Phasen davor normal ab und bleibt dann in der offenen Phase stehen', () => {
    const cd = scheduleCountdown(plan(5, 0, 10), start)!;
    expect(currentPhase(cd, start + 2 * MIN)).toMatchObject({ index: 0, open: false, done: false });
    // Weit nach dem rechnerischen Ende: noch immer die offene Phase, nicht „Zeit ist um“
    for (const t of [5 * MIN, 16 * MIN, 600 * MIN]) {
      expect(currentPhase(cd, start + t)).toMatchObject({ index: 1, open: true, done: false });
      expect(countdownStatus(cd, start + t)).toMatchObject({ done: false, warn: false, left: null });
    }
  });

  it('eine offene Phase zuerst ist sofort aktuell', () => {
    const cd = scheduleCountdown(plan(0, 5), start)!;
    expect(currentPhase(cd, start)).toMatchObject({ index: 0, open: true, done: false });
    expect(currentPhase(cd, start + 60 * MIN)).toMatchObject({ index: 0, open: true });
  });

  it('„Nächste Phase“ schließt die offene Phase: die folgende beginnt jetzt mit voller Dauer', () => {
    const cd = scheduleCountdown(plan(5, 0, 10), start)!;
    const at = start + 37 * MIN + 400;
    const next = skipPhase(cd, at);
    expect(currentPhase(next, at)).toMatchObject({ index: 2, open: false, done: false, endsAt: at + 10 * MIN });
    expect(currentPhase(next, at + 10 * MIN - 1)!.index).toBe(2);
    expect(countdownStatus(next, at + 10 * MIN).done).toBe(true);
    // Die geschlossene Phase bleibt geschlossen, auch wenn sie nur Sekunden lief
    const quick = skipPhase(skipPhase(scheduleCountdown(plan(0, 0, 5), start)!, start + 300), start + 600);
    expect(currentPhase(quick, start + 700)).toMatchObject({ index: 2, open: false });
  });

  it('zwei offene Phasen hintereinander: jede wartet auf die Moderation', () => {
    const cd = scheduleCountdown(plan(0, 0), start)!;
    const first = skipPhase(cd, start + 3 * MIN);
    expect(currentPhase(first, start + 90 * MIN)).toMatchObject({ index: 1, open: true, done: false });
    const second = skipPhase(first, start + 91 * MIN);
    expect(countdownStatus(second, start + 91 * MIN).done).toBe(true);
  });

  it('eine offene letzte Phase endet erst mit „Phase beenden“', () => {
    const cd = scheduleCountdown(plan(5, 0), start)!;
    expect(countdownStatus(cd, start + 300 * MIN).done).toBe(false);
    const ended = skipPhase(cd, start + 20 * MIN);
    expect(countdownStatus(ended, start + 20 * MIN).done).toBe(true);
    expect(currentPhase(ended, start + 20 * MIN)).toMatchObject({ index: 1, done: true });
  });

  it('Überspringen aus einer festen Phase führt in die offene, ohne sie zu schließen', () => {
    const cd = scheduleCountdown(plan(5, 0, 10), start)!;
    const next = skipPhase(cd, start + MIN);
    expect(currentPhase(next, start + MIN)).toMatchObject({ index: 1, open: true });
    expect(currentPhase(next, start + 200 * MIN)).toMatchObject({ index: 1, open: true });
  });

  it('Verlängern: vor der offenen Phase verlängert die feste, in der offenen ändert es nichts', () => {
    const cd = scheduleCountdown(plan(5, 0, 10), start)!;
    const longer = extendCountdown(cd, 60, start + MIN);
    expect(currentPhase(longer, start + 5 * MIN + 30_000)).toMatchObject({ index: 0 });
    expect(currentPhase(longer, start + 6 * MIN)).toMatchObject({ index: 1, open: true });
    expect(extendCountdown(cd, 60, start + 30 * MIN)).toEqual(cd);
  });

  it('meldet keine Warnung vor dem Ende der offenen Phase, aber den Wechsel in sie hinein', () => {
    const cd = scheduleCountdown(plan(5, 0), start)!;
    expect(countdownStatus(cd, start + 4.5 * MIN)).toMatchObject({ index: 0, warn: true, done: false });
    expect(countdownStatus(cd, start + 5 * MIN)).toMatchObject({ index: 1, warn: false, done: false, left: null });
  });

  it('ohne offene Phasen bleibt alles wie bisher', () => {
    const cd = scheduleCountdown(plan(5, 10), start)!;
    expect(cd.phases!.some((p) => p.open)).toBe(false);
    expect(countdownStatus(cd, start + 15 * MIN)).toMatchObject({ done: true, left: 0 });
    expect(countdownStatus(cd, start + 14 * MIN + 30_000)).toMatchObject({ index: 1, warn: true, left: 30_000 });
    const free: Countdown = { endsAt: start + 2 * MIN, seconds: 120 };
    expect(countdownStatus(free, start + MIN)).toMatchObject({ index: 0, done: false, warn: true, left: MIN });
    expect(countdownStatus(free, start + 2 * MIN).done).toBe(true);
  });
});
