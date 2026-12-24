import type { PodiumPlace, PodiumView, PublicSlide } from '@slides/shared';
import { Trophy } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { Confetti } from './Confetti.tsx';
import { AnimatedNumber, EASE } from '../lib/liveMotion.tsx';
import { StageText } from './stageEdit.tsx';
import './podium-stage.css';

/** Im Editor gibt es keine Rangliste – dort zeigt die Bühne ein Beispiel */
const EXAMPLE: PodiumView = {
  places: [
    { rank: 1, names: ['Anna'], points: 4820 },
    { rank: 2, names: ['Ben'], points: 4310 },
    { rank: 3, names: ['Clara'], points: 3975 },
  ],
  rest: [
    { rank: 4, name: 'Dana', points: 3600 },
    { rank: 5, name: 'Emil', points: 3410 },
    { rank: 6, name: 'Fatma', points: 2980 },
  ],
  more: 0,
  total: 6,
};

/** Namen je Stufe bei Gleichstand */
const MAX_NAMES = 3;

/** Reihenfolge auf dem Treppchen: 2 – 1 – 3 (nur vorhandene Stufen) */
const ORDER = [1, 0, 2];
const HEIGHT = ['is-first', 'is-second', 'is-third'];

/**
 * Quiz-Finale: Treppchen für die ersten drei Ränge (Gleichstand = eine Stufe mit mehreren
 * Namen), darunter die nächsten Plätze. Stufen wachsen beim Betreten aus dem Boden;
 * „Weiter“ deckt von unten auf (Platz 3, 2, 1) – verdeckte Stufen kennt der Beamer nur
 * als `null`. Bewegung über motion, `MotionConfig reducedMotion="user"` der Bühne.
 */
export function PodiumStage({ slide, podium }: { slide: Extract<PublicSlide, { type: 'podium' }>; podium: PodiumView | null | undefined }) {
  const view = podium ?? EXAMPLE;
  const example = !podium;
  const winner = podium?.places[0] ?? null;
  // Konfetti, sobald Platz 1 aufgedeckt wird – nicht, wenn die Folie schon aufgedeckt geladen wird
  const [burst, setBurst] = useState(0);
  const hadWinner = useRef(!!winner);
  useEffect(() => {
    if (winner && !hadWinner.current) setBurst((b) => b + 1);
    hadWinner.current = !!winner;
  }, [winner]);
  return (
    <div className="podium-stage">
      {burst > 0 && <Confetti burst={burst} />}
      <div className="podium-head">
        <StageText as="h1" className="stage-title podium-title" field="title" value={slide.config.title} placeholder="Quiz-Finale" />
        {view.total > 0 && (
          <span className="stage-pill">{example ? 'Beispiel' : `${view.total} ${view.total === 1 ? 'hat' : 'haben'} mitgespielt`}</span>
        )}
      </div>
      {view.places.length === 0 ? (
        <div className="stage-waiting">
          <Trophy /> <span>Noch keine Punkte</span>
        </div>
      ) : (
        <div className="podium-body">
          <div className="podium" data-places={view.places.length}>
            {ORDER.filter((i) => i < view.places.length).map((i, k) => (
              <Step key={i} index={i} place={view.places[i] ?? null} delay={k * 0.08} />
            ))}
          </div>
          {view.rest.length > 0 && (
            <ol className="podium-rest">
              {view.rest.map((e) => (
                <li key={`${e.rank}-${e.name}`}>
                  <span className="podium-rest-rank tabular">{e.rank}.</span>
                  <span className="podium-rest-name">{e.name}</span>
                  <span className="podium-rest-points tabular">{e.points.toLocaleString('de-DE')}</span>
                </li>
              ))}
              {view.more > 0 && <li className="podium-rest-more">+ {view.more} weitere</li>}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

function Step({ index, place, delay }: { index: number; place: PodiumPlace | null; delay: number }) {
  return (
    <div className={`podium-step ${HEIGHT[index]} ${place ? 'is-revealed' : 'is-hidden'}`}>
      <div className="podium-winner">
        <AnimatePresence>
          {place && (
            <motion.div
              className="podium-names"
              initial={{ opacity: 0, y: 24, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ type: 'spring', stiffness: 260, damping: 18 }}
            >
              {/* Gleichstand: Namen in einer Zeile (höchstens zwei Zeilen hoch), ab vier „+ n weitere“ –
                  sonst wüchse der Stapel über den Titel */}
              <span className={`podium-name ${place.names.length > 1 ? 'is-shared' : ''}`}>
                {place.names.slice(0, MAX_NAMES).join(', ')}
              </span>
              {place.names.length > MAX_NAMES && <span className="podium-more">+ {place.names.length - MAX_NAMES} weitere gleichauf</span>}
              <AnimatedNumber className="podium-points tabular" value={place.points} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <motion.div
        className="podium-block"
        initial={{ scaleY: 0 }}
        animate={{ scaleY: 1 }}
        transition={{ duration: 0.55, ease: EASE, delay }}
      >
        <span className="podium-rank tabular">
          {place && index === 0 && (
            <motion.span
              className="podium-trophy"
              initial={{ scale: 0, rotate: -20 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 300, damping: 14, delay: 0.15 }}
            >
              <Trophy />
            </motion.span>
          )}
          {place ? `${place.rank}.` : '?'}
        </span>
      </motion.div>
    </div>
  );
}
