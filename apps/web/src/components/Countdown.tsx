import { countdownStatus, type Countdown } from '@slides/shared';
import { Timer } from 'lucide-react';
import { useServerNow } from '../lib/serverNow.ts';

export function formatRemaining(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** Minuten aus Sekunden, für „danach: 10 Min. …“ */
export function formatMinutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m >= 1 ? `${m} Min.` : `${seconds} Sek.`;
}

/**
 * Restzeit des Countdowns – auf Beamer, Handy und im Steuerpult gleich. Bei
 * Phasen: Restzeit und Bezeichnung der aktuellen Phase.
 */
export function CountdownBadge({ countdown, offset, className = '' }: { countdown: Countdown | null; offset: number; className?: string }) {
  const now = useServerNow(offset, !!countdown, 200);
  if (!countdown) return null;
  // Aus Serverzeit statt aus `endsAt`: eine offene Phase (ohne feste Zeit) läuft nie ab
  const { phase, done, left } = countdownStatus(countdown, now);
  return (
    <span
      className={`countdown-badge ${done ? 'is-done' : ''} ${className}`}
      role="timer"
      aria-live="off"
      title={phase ? (phase.count > 1 ? `Phase ${phase.index + 1} von ${phase.count}: ${phase.label}` : phase.label) : undefined}
    >
      <Timer aria-hidden />
      {phase && !done && (
        <span className="countdown-phase">
          {phase.label}
          {phase.count > 1 && <span className="countdown-phase-count tabular"> {`${phase.index + 1}/${phase.count}`}</span>}
        </span>
      )}
      <span className="tabular">{done ? 'Zeit ist um' : left === null ? 'offen' : formatRemaining(left)}</span>
    </span>
  );
}
