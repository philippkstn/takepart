import { currentTaskStep, type Countdown, type SlideConfigs } from '@slides/shared';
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
}: {
  slideId: number;
  steps: SlideConfigs['tasks']['steps'];
  countdown: Countdown | null | undefined;
  offset: number;
  className?: string;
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
            <span className="task-step-mark tabular" aria-hidden>
              {state === 'is-done' ? <Check /> : i + 1}
            </span>
            <span className="task-step-label">{s.label}</span>
            <span className="task-step-minutes tabular">{s.minutes} Min.</span>
          </li>
        );
      })}
    </ol>
  );
}
