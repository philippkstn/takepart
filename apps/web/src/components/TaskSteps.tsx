import { currentTaskStep, type Countdown, type SlideConfigs, type TaskProgress } from '@slides/shared';
import { Check } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { EASE } from '../lib/liveMotion.tsx';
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
  follow = false,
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
  /** Beamer: Liste scrollt selbst und hält die laufende Unteraufgabe im Blick */
  follow?: boolean;
}) {
  const running = countdown?.slideId === slideId;
  const now = useServerNow(offset, running);
  const step = currentTaskStep(slideId, countdown, now);
  const list = useRef<HTMLOListElement>(null);
  const current = step && !step.done ? step.index : null;
  // Laufende Unteraufgabe in den sichtbaren Bereich holen (nur beim Wechsel). Nur die Liste
  // scrollen – `scrollIntoView` schöbe auch die Bühne und den Beamer-Rahmen mit
  useEffect(() => {
    const box = list.current;
    if (!follow || current === null || !box) return;
    const item = box.children[current] as HTMLElement | undefined;
    if (!item) return;
    const offset = item.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const top = Math.max(0, offset - (box.clientHeight - item.offsetHeight) / 2);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
  }, [follow, current]);
  return (
    <ol ref={list} className={`task-steps ${step ? 'is-running' : ''} ${follow ? 'is-follow' : ''} ${className}`}>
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
            <span
              className="task-step-minutes tabular"
              title={s.minutes > 0 ? undefined : 'Ohne feste Zeit – läuft, bis die Moderation weiterschaltet'}
            >
              {s.minutes > 0 ? `${s.minutes} Min.` : 'offen'}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Wer alle Unteraufgaben abgehakt hat – zuletzt fertig geworden vorn, ohne Namen nur gezählt.
 * Neue Namen erscheinen an erster Stelle, die übrigen gleiten weiter. Auf dem Beamer
 * verkleinert `useStageFit` die Namen, wenn es viele werden.
 */
export function TaskFinished({ progress, title = 'Fertig', limit }: { progress: TaskProgress; title?: string; limit?: number }) {
  const count = progress.finished.length + progress.finishedUnnamed;
  // Auf dem Beamer nur die ersten Namen – bei 300 Teilnehmenden zählt die Zahl
  const names = limit === undefined ? progress.finished : progress.finished.slice(0, limit);
  const reduce = useReducedMotion();
  // Gleiche Namen von hinten durchzählen (die Ältesten zuerst): So behält jeder seine Kennung, wenn vorn jemand dazukommt
  const seen = new Map<string, number>();
  const keys = [...progress.finished].reverse().map((name) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return `${name}#${n}`;
  });
  keys.reverse();
  const more = progress.finished.length - names.length + progress.finishedUnnamed;
  return (
    <section className="task-finished" aria-live="polite">
      <h2 className="tasks-section-title">
        {title} <span className="tabular">{count}</span>
        {progress.working > 0 && <span className="faint"> · {progress.working} noch dabei</span>}
      </h2>
      {count === 0 ? (
        <p className="small faint" style={{ margin: 0 }}>
          Noch niemand – die Unteraufgaben lassen sich auf dem eigenen Gerät abhaken.
        </p>
      ) : (
        <ul className="task-finished-names">
          {names.map((name, i) => (
            <motion.li
              key={keys[i]}
              layout="position"
              initial={reduce ? false : { opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: reduce ? 0 : 0.45, ease: EASE }}
            >
              <Check aria-hidden /> <span className="task-finished-name">{name}</span>
            </motion.li>
          ))}
          {more > 0 && <li className="is-more">{names.length > 0 ? `+ ${more} weitere` : `${more} ohne Namen`}</li>}
        </ul>
      )}
    </section>
  );
}
