import type { JoinFace, JoinFaces, PublicSlide } from '@slides/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatedNumber } from '../lib/liveMotion.tsx';
import { StageText } from './stageEdit.tsx';
import { formatCode, joinHost, joinUrl, QrCode } from './ui.tsx';
import './join-stage.css';

/** Im Editor (niemand verbunden, keine Daten): ein paar Beispiel-Kreise, damit man sieht, was kommt */
const EXAMPLE: JoinFaces = {
  faces: ['Anna', 'Ben', 'Mira', '', 'Sven', 'Lea'].map((name) => ({ initial: name.slice(0, 1), name })),
  more: 0,
};
/** So lange zeigt eine Pille den Namen, bevor sie wieder zum Kreis wird */
const NAME_MS = 2600;
/** Etwa so oft öffnet sich zufällig ein Kreis zur Namens-Pille */
const RANDOM_MS = 3400;
/** Platz für eine offene Pille, den die Kapazität freihält (in Kreisen) */
const PILL_RESERVE = 4;

/**
 * Beitritts-Folie, Gestaltung „Willkommen“: Titel, zwei Schritte, der Code groß, der
 * QR-Code rechts und unten eine schlanke Reihe mit einem Kreis je verbundener Person
 * (`DisplayView.joinFaces`). Die Kreise schweben leicht; wer dazukommt (oder seinen
 * Namen eingibt), erscheint kurz als Pille mit dem Namen, die dann zum Kreis mit dem
 * Anfangsbuchstaben schrumpft – zwischendurch öffnet sich zufällig ein Kreis zur Pille.
 * Ohne Namen ein leerer Kreis. Im Editor ein paar Beispiele.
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
  // Passt nicht jede Person in die Reihe, stehen die jüngsten Beitritte da (dort springt man auf)
  const row = useRef<HTMLSpanElement>(null);
  const capacity = useFaceCapacity(row);
  const start = Math.max(0, all.faces.length - capacity);
  const open = useOpenPills(all.faces, start);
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
          <AnimatePresence initial={false}>
            {all.faces.slice(start).map((face, k) => (
              // Schlüssel = Platz in der Beitrittsreihenfolge: Wer neu dazukommt, springt hinten auf
              <Face key={start + k} face={face} index={start + k} open={open.has(start + k)} />
            ))}
          </AnimatePresence>
        </span>
      </div>
    </div>
  );
}

/** Ein Kreis (Anfangsbuchstabe) bzw. eine offene Pille (Name); die Hülle schwebt per CSS, der Inhalt gleitet per motion */
function Face({ face, index, open }: { face: JoinFace; index: number; open: boolean }) {
  const showName = open && !!face.name;
  return (
    <motion.span
      className="join-face-float"
      style={{ ['--i' as string]: index % 7 }}
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 420, damping: 24 }}
    >
      <motion.span
        layout
        className={`join-stage-face ${face.initial ? '' : 'is-anonymous'} ${showName ? 'is-open' : ''}`}
        transition={{ layout: { type: 'spring', stiffness: 260, damping: 26 } }}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={showName ? 'name' : 'initial'}
            layout="position"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            {showName ? face.name : face.initial}
          </motion.span>
        </AnimatePresence>
      </motion.span>
    </motion.span>
  );
}

/**
 * Welche Kreise gerade als Pille offen sind: neu Dazugekommene und frisch Benannte für
 * `NAME_MS`, dazu etwa alle `RANDOM_MS` ein zufälliger sichtbarer Kreis mit Namen. Rein im
 * Browser, flüchtig – der Beamer entscheidet selbst, nichts wird gespeichert.
 */
function useOpenPills(faces: JoinFace[], start: number): Set<number> {
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const seen = useRef<string[] | null>(null);
  const timers = useRef(new Set<number>());

  const show = (index: number) => {
    setOpen((o) => new Set(o).add(index));
    const t = window.setTimeout(() => {
      timers.current.delete(t);
      setOpen((o) => {
        const next = new Set(o);
        next.delete(index);
        return next;
      });
    }, NAME_MS);
    timers.current.add(t);
  };

  // Neu dabei oder gerade benannt: einmal den Namen zeigen (nicht beim ersten Laden der Folie)
  useEffect(() => {
    const names = faces.map((f) => f.name);
    const before = seen.current;
    seen.current = names;
    if (!before) return;
    names.forEach((name, i) => {
      if (name && name !== before[i] && i >= start) show(i);
    });
  }, [faces, start]);

  // Zufällig zwischendurch – höchstens eine zusätzliche Pille, nur bei sichtbarem Fenster
  const latest = useRef({ faces, start, open });
  latest.current = { faces, start, open };
  useEffect(() => {
    const tick = () => {
      const { faces, start, open } = latest.current;
      if (document.hidden || open.size > 0) return;
      const candidates = faces.map((f, i) => (i >= start && f.name ? i : -1)).filter((i) => i >= 0);
      if (candidates.length === 0) return;
      show(candidates[Math.floor(Math.random() * candidates.length)]!);
    };
    const interval = window.setInterval(tick, RANDOM_MS);
    const pending = timers.current;
    return () => {
      window.clearInterval(interval);
      for (const t of pending) window.clearTimeout(t);
    };
  }, []);

  return open;
}

/** Wie viele Kreise in die eine Zeile passen – mit Reserve für eine offene Pille (gemessen, folgt der Bühnengröße) */
function useFaceCapacity(ref: React.RefObject<HTMLElement | null>): number {
  const [capacity, setCapacity] = useState(Infinity);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const em = parseFloat(getComputedStyle(el).fontSize);
      // Kreis 1,3em + Abstand 0,35em (siehe join-stage.css)
      const perRow = Math.floor((el.clientWidth + 0.35 * em) / (1.65 * em));
      setCapacity(Math.max(1, perRow - PILL_RESERVE));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return capacity;
}
