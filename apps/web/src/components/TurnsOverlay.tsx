import { turnsWindow, type TurnsDisplayView } from '@slides/shared';
import { AnimatePresence, motion } from 'motion/react';
import { counted } from '../lib/plural.ts';
import './turns-stage.css';

/**
 * Reihum auf der Bühne: auf Wunsch die ganze Reihenfolge als Liste (aktuelle Person
 * hervorgehoben, erledigte gedämpft); „Jetzt · Danach“ zeigt `TurnsBadge` in der
 * Statuszeile. Nur Namen, nie IDs. Liegt über der Folie, unter Pause und
 * Schwarzbild; Bewegung schaltet `MotionConfig reducedMotion="user"` ab.
 */
export function TurnsOverlay({ turns }: { turns: TurnsDisplayView | null | undefined }) {
  const current = turns && turns.current !== null ? turns.current : null;
  const shown = !!turns?.shown;
  const names = turns?.names ?? [];
  const win = turnsWindow(names.length, current);
  const windowed = win.before + win.after > 0;
  const columns = windowed ? 1 : names.length > 12 ? 3 : names.length > 6 ? 2 : 1;

  return (
    <>
      <AnimatePresence>
        {shown && (
          <motion.div
            className="spotlight turns-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
          >
            <motion.div
              className={`spotlight-card turns-card cols-${columns}${windowed ? ' is-window' : ''}`}
              initial={{ scale: 0.96, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              transition={{ duration: 0.32, ease: [0.2, 0.8, 0.2, 1] }}
            >
              <span className="spotlight-kicker">
                Reihenfolge
                {windowed && (
                  <span className="turns-stage-count tabular">
                    {' · '}
                    {current === null ? counted(names.length, 'Person', 'Personen') : `${current + 1} von ${names.length}`}
                  </span>
                )}
              </span>
              {windowed ? (
                <TurnsWindow names={names} current={current} win={win} />
              ) : (
                <ol className="turns-stage-list">
                  {names.map((name, i) => {
                    const state = current === null ? '' : i === current ? 'is-current' : i < current ? 'is-done' : '';
                    return (
                      <li key={`${i}-${name}`} className={state} aria-current={i === current ? 'true' : undefined}>
                        <span className="turns-stage-pos tabular">{i + 1}</span>
                        <span className="turns-stage-name">{name}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/**
 * Viele Personen (`turnsWindow`): nur die letzten Erledigten, wer dran ist, und die
 * Nächsten – die übrigen als Zahl. Beim Weiterklicken gleitet die Liste eine Zeile nach
 * oben (Schlüssel = Position, `layout`), oben blendet eine Zeile aus, unten eine ein;
 * der Fortschrittsbalken wächst mit.
 */
function TurnsWindow({
  names,
  current,
  win,
}: {
  names: string[];
  current: number | null;
  win: ReturnType<typeof turnsWindow>;
}) {
  const done = current === null ? 0 : current;
  const rows = names.slice(win.start, win.end).map((name, k) => ({ name, i: win.start + k }));
  return (
    <div className="turns-window">
      <div className="turns-progress" aria-hidden>
        <motion.div
          className="turns-progress-bar"
          animate={{ width: `${(done / names.length) * 100}%` }}
          transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}
        />
      </div>
      <p className="turns-window-more" aria-hidden={win.before === 0}>
        {win.before > 0 ? `${win.before} schon dran gewesen` : '\u00a0'}
      </p>
      <ol className="turns-stage-list">
        <AnimatePresence initial={false} mode="popLayout">
          {rows.map(({ name, i }) => {
            const state = current === null ? '' : i === current ? 'is-current' : i < current ? 'is-done' : '';
            return (
              <motion.li
                key={i}
                layout="position"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -14 }}
                transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
                className={state}
                aria-current={i === current ? 'true' : undefined}
              >
                <span className="turns-stage-pos tabular">{i + 1}</span>
                <span className="turns-stage-name">{name}</span>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
      <p className="turns-window-more" aria-hidden={win.after === 0}>
        {win.after > 0 ? `+ ${win.after} weitere` : '\u00a0'}
      </p>
    </div>
  );
}

/** „Jetzt · Danach“ in der Statuszeile der Bühne (neben dem Countdown) – verdeckt keine Inhalte. */
export function TurnsBadge({ turns }: { turns: TurnsDisplayView | null | undefined }) {
  if (!turns || turns.current === null || turns.shown) return null;
  const now = turns.names[turns.current];
  const next = turns.names[turns.current + 1];
  if (!now) return null;
  return (
    <span className="stage-turns" role="status">
      <span className="turns-bar-label">Jetzt</span>
      <strong className="turns-bar-name">{now}</strong>
      {next && (
        <>
          <span className="turns-bar-sep" aria-hidden>
            ·
          </span>
          <span className="turns-bar-label">Danach</span>
          <span className="turns-bar-name">{next}</span>
        </>
      )}
    </span>
  );
}
