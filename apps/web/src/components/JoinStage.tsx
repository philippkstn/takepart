import type { JoinFaces, PublicSlide } from '@slides/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { AnimatedNumber } from '../lib/liveMotion.tsx';
import { StageText } from './stageEdit.tsx';
import { formatCode, joinHost, joinUrl, QrCode } from './ui.tsx';
import './join-stage.css';

/** Im Editor (niemand verbunden, keine Daten): ein paar Beispiel-Kreise, damit man sieht, was kommt */
const EXAMPLE: JoinFaces = { faces: ['A', 'B', 'M', '', 'S', 'L'], more: 0 };

/**
 * Beitritts-Folie, Gestaltung „Willkommen“: Titel, zwei Schritte, der Code groß, der
 * QR-Code rechts und unten eine Reihe, in der für jede verbundene Person ein Kreis mit
 * ihrem Anfangsbuchstaben aufspringt (`DisplayView.joinFaces`, nie ganze Namen; ohne
 * Namen ein leerer Kreis). Im Editor gibt es keine – dort ein paar Beispiele.
 */
export function JoinWelcomeStage({
  slide,
  code,
  participants,
  faces,
}: {
  slide: Extract<PublicSlide, { type: 'join' }>;
  code: string;
  participants: number;
  faces: JoinFaces | null | undefined;
}) {
  const all = faces ?? (participants === 0 ? EXAMPLE : { faces: [], more: participants });
  // Passt nicht jede Person in die zwei Zeilen, stehen die jüngsten Beitritte da (dort springt
  // man auf) und die früheren vorn als „+n“
  const row = useRef<HTMLSpanElement>(null);
  const capacity = useFaceCapacity(row);
  const fits = all.faces.length + (all.more > 0 ? 1 : 0) <= capacity;
  const visible = fits ? all.faces.length : Math.max(0, capacity - 1);
  const start = all.faces.length - visible;
  const earlier = start + all.more;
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
        <span className="join-stage-faces" aria-hidden ref={row}>
          {earlier > 0 && <span className="join-stage-face is-more tabular">+{earlier}</span>}
          <AnimatePresence initial={false}>
            {all.faces.slice(start).map((letter, k) => (
              // Schlüssel = Platz in der Beitrittsreihenfolge: Wer neu dazukommt, springt hinten auf
              <motion.span
                key={start + k}
                className={`join-stage-face ${letter ? '' : 'is-anonymous'}`}
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 520, damping: 22 }}
              >
                {letter}
              </motion.span>
            ))}
          </AnimatePresence>
        </span>
      </div>
    </div>
  );
}

/** Wie viele Kreise in zwei Zeilen der Reihe passen (gemessen, folgt der Bühnengröße) */
function useFaceCapacity(ref: React.RefObject<HTMLElement | null>): number {
  const [capacity, setCapacity] = useState(Infinity);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const em = parseFloat(style.fontSize);
      // Kreis 1,55em + Abstand 0,3em (siehe join-stage.css)
      const perRow = Math.max(1, Math.floor((el.clientWidth + 0.3 * em) / (1.85 * em)));
      setCapacity(perRow * 2);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return capacity;
}
