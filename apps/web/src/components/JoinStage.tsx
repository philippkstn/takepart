import type { PublicSlide } from '@slides/shared';
import { AnimatePresence, motion } from 'motion/react';
import { AnimatedNumber } from '../lib/liveMotion.tsx';
import { StageText } from './stageEdit.tsx';
import { formatCode, joinHost, joinUrl, QrCode } from './ui.tsx';
import './join-stage.css';

/** So viele Punkte zeigt die Reihe „schon dabei“ höchstens, der Rest steht als Zahl daneben */
const MAX_DOTS = 60;

/**
 * Beitritts-Folie, Gestaltung „Willkommen“: Titel, zwei Schritte, der Code groß, der
 * QR-Code rechts und unten eine Reihe, in der für jede verbundene Person ein Punkt
 * aufspringt (nur gezählt, nie Namen – `DisplayView.participants`).
 */
export function JoinWelcomeStage({
  slide,
  code,
  participants,
}: {
  slide: Extract<PublicSlide, { type: 'join' }>;
  code: string;
  participants: number;
}) {
  const dots = Math.min(participants, MAX_DOTS);
  return (
    <div className="join-stage">
      <div className="join-stage-intro">
        <StageText as="h1" className="stage-title join-stage-title" field="title" value={slide.config.title} placeholder="Mach mit!" />
        <StageText as="p" className="stage-body join-stage-body" field="body" value={slide.config.body} multiline placeholder="Untertitel (optional)" />
        <ol className="join-stage-steps">
          <li>
            <span className="join-stage-num" aria-hidden>
              1
            </span>
            <span>
              QR-Code scannen oder <strong>{joinHost()}</strong> öffnen
            </span>
          </li>
          <li>
            <span className="join-stage-num" aria-hidden>
              2
            </span>
            <span>Code eingeben</span>
          </li>
        </ol>
        <div className="join-stage-code tabular" aria-label={`Code ${code}`}>
          {formatCode(code)}
        </div>
      </div>
      <div className="join-stage-qr">
        <QrCode text={joinUrl(code)} className="join-stage-qr-svg" />
      </div>
      <div className="join-stage-crowd" role="status">
        <span className="join-stage-count">
          {participants === 0 ? (
            'Wir warten auf die Ersten'
          ) : (
            <>
              <AnimatedNumber className="tabular" value={participants} /> {participants === 1 ? 'ist dabei' : 'sind dabei'}
            </>
          )}
        </span>
        <span className="join-stage-dots" aria-hidden>
          <AnimatePresence initial={false}>
            {Array.from({ length: dots }, (_, i) => (
              <motion.span
                key={i}
                className="join-stage-dot"
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 520, damping: 22 }}
              />
            ))}
          </AnimatePresence>
          {participants > MAX_DOTS && <span className="join-stage-more tabular">+{participants - MAX_DOTS}</span>}
        </span>
      </div>
    </div>
  );
}
