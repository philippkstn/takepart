import { COUNTDOWN_WARNING_MS as WARNING_MS, countdownStatus, type Countdown, type PhaseInfo } from '@slides/shared';
import { useEffect, useRef, useState } from 'react';
import { audio, playCue } from './cues.ts';

export type CountdownMoment =
  | { kind: 'warning'; phase: PhaseInfo | null }
  | { kind: 'end'; phase: PhaseInfo | null }
  /** Neue Phase hat begonnen */
  | { kind: 'phase'; phase: PhaseInfo };

/** Ton freigeben (Browser erlauben Ton erst nach einer Interaktion) */
export function unlockAudio(): Promise<boolean> {
  const ac = audio();
  if (!ac) return Promise.resolve(false);
  return ac.resume().then(
    () => ac.state === 'running',
    () => false,
  );
}

interface Observed {
  key: string;
  index: number;
  warn: boolean;
  done: boolean;
}

/**
 * Meldet die Momente des laufenden Countdowns: eine Minute vor Ende einer Phase
 * bzw. des Countdowns (nur wenn sie länger als eine Minute dauert), den Beginn
 * jeder weiteren Phase und den Ablauf. Abgeleitet aus Serverzeit bei jedem Takt:
 * Nach einem verdeckten Tab erscheint beim Zurückkehren sofort der aktuelle
 * Wechsel. Was beim ersten Anblick eines Countdowns (Neuladen, gerade
 * gestartet) schon vorbei ist, wird nicht nachgeholt.
 */
export function useCountdownMoments(countdown: Countdown | null, offset: number, onMoment: (moment: CountdownMoment) => void) {
  const latest = useRef(onMoment);
  latest.current = onMoment;
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const observed = useRef<Observed | null>(null);
  const cdRef = useRef(countdown);
  cdRef.current = countdown;
  // Kennung ohne Zeiten: „Nächste Phase“ (rückt `endsAt` vor) und Verlängern bleiben derselbe
  // Countdown – sonst ginge genau der Phasenwechsel verloren, den die Moderation auslöst.
  // Ein neuer Countdown gleicher Form beginnt wieder bei Phase 1 und meldet erst den nächsten Wechsel.
  const key = countdown ? `${countdown.phases?.length ?? 0}:${countdown.phases?.map((p) => p.label).join('\u0000') ?? ''}` : null;

  useEffect(() => {
    observed.current = null;
    if (key === null) return;
    const check = () => {
      const cd = cdRef.current;
      if (!cd) return;
      const now = Date.now() + offsetRef.current;
      // Offene Phase (ohne feste Zeit): weder Warnung noch Ablauf, nur der Wechsel hinein und heraus
      const status = countdownStatus(cd, now);
      const { phase } = status;
      const left = status.left ?? Infinity;
      const next: Observed = { key, index: status.index, done: status.done, warn: status.warn };
      const prev = observed.current;
      observed.current = next;
      if (!prev || prev.key !== key) return;
      if (!prev.done && next.done) latest.current({ kind: 'end', phase });
      else if (phase && next.index > prev.index) latest.current({ kind: 'phase', phase });
      else if (!prev.warn && next.warn && next.index === prev.index && left > WARNING_MS - 15_000)
        latest.current({ kind: 'warning', phase });
    };
    check();
    const id = window.setInterval(check, 250);
    // Beim Zurückkehren in den Tab sofort prüfen, nicht erst beim nächsten (gedrosselten) Takt
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', check);
    };
  }, [key]);
}

/** Älter darf ein Start nicht sein, um noch zu klingen (Neuladen, Rückkehr nach Netzausfall) */
const FRESH_START_MS = 3000;

/**
 * Startton: nur, wenn wirklich ein neuer Countdown beginnt. Erkannt am Beginn (`endsAt - seconds`):
 * Verlängern lässt ihn stehen, „Nächste Phase“ rückt ihn nach vorn (bzw. rundet um unter eine Sekunde).
 */
function useStartSound(countdown: Countdown | null, offset: number) {
  const begin = countdown ? countdown.endsAt - countdown.seconds * 1000 : null;
  const last = useRef(-Infinity);
  useEffect(() => {
    if (begin === null) return;
    const isNew = begin > last.current + 1000;
    last.current = begin;
    if (isNew && Date.now() + offset - begin < FRESH_START_MS) playCue('start');
    // Nur ein neuer Beginn zählt, nicht die nachgeführte Uhr
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [begin]);
}

/**
 * Töne auf dem Beamer: Übung (Start, Phasenwechsel, letzte Minute, Ende) und Pause (letzte Minute, Ende –
 * bewusst ohne Startton). Browser geben Ton erst nach einer Interaktion frei; bis dahin ist `locked` wahr.
 */
export function useCountdownSounds(
  countdown: Countdown | null,
  pause: Countdown | null,
  offset: number,
): { locked: boolean; unlock: () => void } {
  const [locked, setLocked] = useState(() => audio()?.state !== 'running');

  const unlock = () => {
    const ac = audio();
    if (!ac) return;
    void ac.resume().then(() => setLocked(ac.state !== 'running'));
  };

  // Jede Interaktion mit dem Beamer-Fenster (Klick, Taste, Vollbild) gibt den Ton frei.
  useEffect(() => {
    const ac = audio();
    if (!ac) return;
    const onState = () => setLocked(ac.state !== 'running');
    ac.addEventListener('statechange', onState);
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      ac.removeEventListener('statechange', onState);
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  useStartSound(countdown, offset);
  useCountdownMoments(countdown, offset, (moment) => playCue(moment.kind));
  useCountdownMoments(pause, offset, (moment) => playCue(moment.kind === 'warning' ? 'pause-warning' : 'pause-end'));
  return { locked, unlock };
}
