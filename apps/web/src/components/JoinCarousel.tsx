import type { JoinFace } from '@slides/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** So lange zeigt eine Pille den Namen, bevor sie wieder zum Kreis wird */
const NAME_MS = 2600;
/** Etwa so oft öffnet sich zufällig ein Kreis (vorn) zur Namens-Pille */
const RANDOM_MS = 3400;
/** Eine volle Umdrehung der Scheibe */
const TURN_MS = 80_000;
/** Zeitkonstante fürs Ausweichen neben einer offenen Pille */
const PUSH_MS = 180;
/** Kreis (1,3em) plus Abstand – Mindestabstand vorn auf der Scheibe */
const SLOT_EM = 1.75;

/**
 * Winkelabstand je Person: Passen alle vorn nebeneinander (höchstens ¾ der Vorderseite),
 * der Mindestabstand – die Scheibe steht dann still und mittig. Sonst gleichmäßig über den
 * ganzen Kreis verteilt (keine Lücke, die sich herumdreht).
 */
function angleStep(count: number, slots: number): { step: number; still: boolean } {
  const min = (2 * Math.PI) / Math.max(slots, 1);
  if (count * min <= Math.PI * 0.75) return { step: min, still: true };
  return { step: Math.max(min, (2 * Math.PI) / Math.max(count, 1)), still: false };
}

/**
 * Beitritts-Folie „Willkommen“: die Personen als horizontale Drehscheibe. Jeder Kreis sitzt
 * auf einem Kreis von oben gesehen (Winkel je Person); vorn groß und deckend, zu den
 * Rändern kleiner und transparenter, hinten unsichtbar. Passen alle vorn hin, steht die
 * Scheibe still und mittig; sonst dreht sie sich langsam. Wer dazukommt oder seinen Namen
 * eingibt, wird nach vorn gedreht und zeigt kurz den Namen als Pille; zwischendurch öffnet
 * sich zufällig ein Kreis vorn. Positionen schreibt ein `requestAnimationFrame` direkt ins
 * DOM (kein React-Rendern je Bild). Bei reduzierter Bewegung steht die Scheibe.
 */
export function JoinCarousel({ faces }: { faces: JoinFace[] }) {
  const box = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<number, HTMLSpanElement>());
  const [slots, setSlots] = useState(24);
  // Mehr Personen als Plätze auf der Scheibe: die jüngsten (dort springt man auf)
  const start = Math.max(0, faces.length - slots);
  const shown = faces.slice(start);
  const open = useOpenPills(faces, start);

  // Plätze auf der Scheibe aus der Breite: vorn mindestens SLOT_EM Abstand
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const em = parseFloat(getComputedStyle(el).fontSize);
      const radius = el.clientWidth / 2 - em;
      setSlots(Math.max(8, Math.floor((2 * Math.PI * radius) / (SLOT_EM * em))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Drehung: Winkel der vordersten Stelle; neue/benannte Personen dreht `focus` nach vorn
  const motionState = useRef({ base: 0, target: null as number | null, last: 0 });
  const latest = useRef({ count: shown.length, slots, focus: -1 });
  latest.current.count = shown.length;
  latest.current.slots = slots;
  const focusKey = open.focus;
  useEffect(() => {
    if (focusKey < start) return;
    const { step } = angleStep(shown.length, slots);
    const i = focusKey - start;
    // Winkel der Person = base + i·step → nach vorn (0) drehen, auf kürzestem Weg
    const s = motionState.current;
    const want = -i * step;
    const delta = Math.atan2(Math.sin(want - s.base), Math.cos(want - s.base));
    s.target = s.base + delta;
  }, [focusKey, start, slots, shown.length]);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    /** Aktuelle Ausweich-Verschiebung je Kreis (px) */
    const pushed = new WeakMap<HTMLElement, number>();
    const tick = (now: number) => {
      const s = motionState.current;
      const { count, slots } = latest.current;
      const el = box.current;
      const dt = s.last ? Math.min(100, now - s.last) : 16;
      s.last = now;
      const { step, still: fitsFront } = angleStep(count, slots);
      if (s.target !== null) {
        // Nach vorn drehen: zügig, aber weich
        const d = s.target - s.base;
        s.base += d * Math.min(1, dt / 220);
        if (Math.abs(d) < 0.002) s.target = null;
      } else if (fitsFront) {
        // Wenige Personen: still und mittig (gleitet dorthin)
        const center = (-(count - 1) * step) / 2;
        s.base += (center - s.base) * Math.min(1, dt / 400);
      } else if (!reduced) {
        s.base -= (2 * Math.PI * dt) / TURN_MS;
      }
      if (el) {
        const em = parseFloat(getComputedStyle(el).fontSize);
        const radius = el.clientWidth / 2 - em;
        const circle = 1.3 * em;
        const layout = [...items.current].map(([i, node]) => {
          const angle = s.base + i * step;
          const depth = Math.cos(angle);
          return { node, depth, x: Math.sin(angle) * radius, front: Math.max(0, depth) };
        });
        // Offene Pillen schieben die Nachbarn beiseite: um die halbe Mehrbreite nach links bzw.
        // rechts (die Breite wächst per motion, also gleitet das Ausweichen mit)
        const pushes = layout
          .filter((p) => p.node.dataset.open && p.depth > 0)
          .map((p) => ({ x: p.x, extra: Math.max(0, (p.node.firstElementChild as HTMLElement | null)?.offsetWidth ?? circle) - circle }));
        for (const p of layout) {
          let target = 0;
          for (const push of pushes) {
            if (p.x === push.x) continue;
            target += (p.x > push.x ? 1 : -1) * (push.extra / 2 + 0.15 * em) * p.front;
          }
          // Weich ausweichen und zurückgleiten (die gemessene Breite springt sofort auf den
          // Endwert, die Pille wächst aber sichtbar) – exponentielle Annäherung, ~PUSH_MS
          const offset = pushed.get(p.node) ?? 0;
          const eased = offset + (target - offset) * (1 - Math.exp(-dt / PUSH_MS));
          pushed.set(p.node, Math.abs(eased - target) < 0.1 ? target : eased);
          const x = p.x + eased;
          p.node.style.transform = `translate(-50%, -50%) translateX(${x.toFixed(1)}px) scale(${(0.55 + 0.45 * p.front).toFixed(3)})`;
          p.node.style.opacity = p.depth <= 0.05 ? '0' : Math.pow(p.front, 1.6).toFixed(3);
          p.node.style.zIndex = String(Math.round(p.front * 100) + (p.node.dataset.open ? 200 : 0));
          p.node.style.visibility = p.depth <= 0.02 ? 'hidden' : 'visible';
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className="join-carousel" ref={box} aria-hidden>
      {shown.map((face, k) => {
        const index = start + k;
        const isOpen = open.set.has(index) && !!face.name;
        return (
          <span
            key={index}
            className="join-carousel-slot"
            data-open={isOpen ? '1' : undefined}
            ref={(node) => {
              if (node) items.current.set(k, node);
              else items.current.delete(k);
            }}
          >
            <motion.span
              layout
              className={`join-stage-face ${face.initial ? '' : 'is-anonymous'} ${isOpen ? 'is-open' : ''}`}
              initial={{ opacity: 0, scale: 0.4 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring', stiffness: 300, damping: 26 }}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={isOpen ? 'name' : 'initial'}
                  layout="position"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                >
                  {isOpen ? face.name : face.initial}
                </motion.span>
              </AnimatePresence>
            </motion.span>
          </span>
        );
      })}
    </div>
  );
}

/**
 * Welche Kreise gerade als Pille offen sind: neu Dazugekommene und frisch Benannte für
 * `NAME_MS` (die Scheibe dreht sie nach vorn, `focus`), dazu etwa alle `RANDOM_MS` ein
 * zufälliger Kreis vorn mit Namen – jeder nur einmal, bis alle dran waren (je Anzeige der
 * Folie). Rein im Browser, flüchtig.
 */
function useOpenPills(faces: JoinFace[], start: number): { set: Set<number>; focus: number } {
  const [set, setSet] = useState<Set<number>>(() => new Set());
  const [focus, setFocus] = useState(-1);
  const seen = useRef<string[] | null>(null);
  const timers = useRef(new Set<number>());
  /** Schon gezeigte Namen (Platz in der Reihenfolge) – nur für diese Anzeige der Folie */
  const shownNames = useRef(new Set<number>());

  const show = (index: number) => {
    shownNames.current.add(index);
    setSet((o) => new Set(o).add(index));
    const t = window.setTimeout(() => {
      timers.current.delete(t);
      setSet((o) => {
        const next = new Set(o);
        next.delete(index);
        return next;
      });
    }, NAME_MS);
    timers.current.add(t);
  };

  // Neu dabei oder gerade benannt: nach vorn drehen und den Namen zeigen (nicht beim ersten Laden)
  useEffect(() => {
    const names = faces.map((f) => f.name);
    const before = seen.current;
    seen.current = names;
    if (!before) return;
    let last = -1;
    names.forEach((name, i) => {
      if (name && name !== before[i] && i >= start) {
        show(i);
        last = i;
      }
    });
    if (last >= 0) setFocus(last);
  }, [faces, start]);

  // Zufällig zwischendurch eine Person vorn – nur bei sichtbarem Fenster und wenn keine Pille offen ist
  const latest = useRef({ faces, start, set });
  latest.current = { faces, start, set };
  useEffect(() => {
    const tick = () => {
      const { faces, start, set } = latest.current;
      if (document.hidden || set.size > 0) return;
      const named = faces.map((f, i) => (i >= start && f.name ? i : -1)).filter((i) => i >= 0);
      // Solange die Folie steht, jeden Namen nur einmal – erst wenn alle dran waren, von vorn
      if (named.length > 0 && named.every((i) => shownNames.current.has(i))) shownNames.current.clear();
      const front = [...document.querySelectorAll<HTMLElement>('.join-carousel-slot')]
        .map((node, k) => ({ i: start + k, opacity: Number(node.style.opacity || 0) }))
        .filter(({ i, opacity }) => opacity > 0.75 && faces[i]?.name && !shownNames.current.has(i))
        .map(({ i }) => i);
      if (front.length === 0) return;
      show(front[Math.floor(Math.random() * front.length)]!);
    };
    const interval = window.setInterval(tick, RANDOM_MS);
    const pending = timers.current;
    return () => {
      window.clearInterval(interval);
      for (const t of pending) window.clearTimeout(t);
    };
  }, []);

  return { set, focus };
}
