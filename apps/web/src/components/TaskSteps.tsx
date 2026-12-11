import { currentTaskStep, type Countdown, type SlideConfigs, type TaskProgress } from '@slides/shared';
import { Check } from 'lucide-react';
import { useServerNow } from '../lib/serverNow.ts';
import './tasks.css';

/**
 * Unteraufgaben einer Aufgaben-Folie. Läuft der Countdown dieser Folie, ist die aktuelle
 * hervorgehoben und die erledigten sind abgehakt – abgeleitet aus Startzeit und Dauern
 * (`currentTaskStep`), nie gespeichert. Ohne Countdown stehen alle gleichwertig da.
 */
export function TaskSteps({
  slideId,
  steps,
  countdown,
  offset,
  className = '',
  checked,
  onToggle,
  disabled = false,
  counts,
}: {
  slideId: number;
  steps: SlideConfigs['tasks']['steps'];
  countdown: Countdown | null | undefined;
  offset: number;
  className?: string;
  /** Handy: eigene Haken (Indizes) – mit `onToggle` werden die Zeilen zu Kästchen */
  checked?: readonly number[];
  onToggle?: (index: number) => void;
  disabled?: boolean;
  /** Beamer/Steuerpult: wie viele die Unteraufgabe abgehakt haben */
  counts?: readonly number[];
}) {
  const running = countdown?.slideId === slideId;
  const now = useServerNow(offset, running);
  const step = currentTaskStep(slideId, countdown, now);
  return (
    <ol className={`task-steps ${step ? 'is-running' : ''} ${className}`}>
      {steps.map((s, i) => {
        const state = !step ? '' : i < step.index || (step.done && i === step.index) ? 'is-done' : i === step.index ? 'is-current' : '';
        return (
          <li key={i} className={state} aria-current={state === 'is-current' ? 'step' : undefined}>
            {onToggle ? (
              <label className={`task-check ${checked?.includes(i) ? 'is-checked' : ''}`}>
                <input type="checkbox" checked={checked?.includes(i) ?? false} disabled={disabled} onChange={() => onToggle(i)} />
                <span className="task-check-box" aria-hidden>
                  <Check />
                </span>
                <span className="task-step-label">{s.label}</span>
              </label>
            ) : (
              <>
                <span className="task-step-mark tabular" aria-hidden>
                  {state === 'is-done' ? <Check /> : i + 1}
                </span>
                <span className="task-step-label">{s.label}</span>
              </>
            )}
            {counts && (
              <span className="task-step-count tabular" title="So viele haben das abgehakt">
                <Check aria-hidden /> {counts[i] ?? 0}
              </span>
            )}
            <span className="task-step-minutes tabular">{s.minutes} Min.</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Wer alle Unteraufgaben abgehakt hat – Namen, ohne Namen nur gezählt */
export function TaskFinished({ progress, title = 'Fertig' }: { progress: TaskProgress; title?: string }) {
  const count = progress.finished.length + progress.finishedUnnamed;
  return (
    <section className="task-finished" aria-live="polite">
      <h2 className="tasks-section-title">
        {title} <span className="tabular">{count}</span>
        {progress.working > 0 && <span className="faint"> · {progress.working} noch dabei</span>}
      </h2>
      {count === 0 ? (
        <p className="small faint" style={{ margin: 0 }}>
          Noch niemand – auf dem Handy lassen sich die Unteraufgaben abhaken.
        </p>
      ) : (
        <ul className="task-finished-names">
          {progress.finished.map((name, i) => (
            <li key={`${name}-${i}`}>
              <Check aria-hidden /> {name}
            </li>
          ))}
          {progress.finishedUnnamed > 0 && (
            <li>
              <Check aria-hidden /> {progress.finishedUnnamed} ohne Namen
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
