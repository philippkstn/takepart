import type { JoinFace } from '@slides/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** So lange zeigt eine Pille den Namen (bzw. hebt die Reihe einen Neuzugang hervor) */
const NAME_MS = 2600;
/** Etwa so oft öffnet sich zufällig ein Kreis (vorn) zur Namens-Pille – nur, solange die Scheibe dreht */
const RANDOM_MS = 3400;
/** Eine volle Umdrehung der Scheibe */
const TURN_MS = 80_000;
/** Zeitkonstante fürs Ausweichen neben einer offenen Pille */
const PUSH_MS = 180;
/** Kreis (1,3em) plus Abstand – Mindestabstand vorn auf der Scheibe */
const SLOT_EM = 1.75;
/** Zurück von der Scheibe zur Reihe erst, wenn die Reihe deutlich passt (kein Hin und Her an der Grenze) */
const ROW_BACK = 0.85;

/**
 * Schlüssel je Person aus Name und Vorkommen („Anna#0“, „Anna#1“, ohne Namen „#0“ …). Die
 * Liste enthält nur Verbundene: Verliert jemand weiter vorn die Verbindung, rücken alle
 * dahinter um einen Platz – über den Platz verglichen sähe das aus, als wären alle neu.
 */
function faceKeys(faces: JoinFace[]): string[] {
  const seen = new Map<string, number>();
  return faces.map((f) => {
    const n = seen.get(f.name) ?? 0;
    seen.set(f.name, n + 1);
    return `${f.name}#${n}`;
  });
}

/**
 * Personen auf der Beitritts-Folie „Willkommen“. Passen alle Namen nebeneinander in die
 * Zeile, stehen sie dort ruhig als Reihe (`JoinRow`) – bei wenigen Personen soll nichts
 * pulsieren, drehen oder verrutschen. Erst wenn sie nicht mehr passen, wird daraus die
 * Drehscheibe (`Carousel`). Gemessen an einer unsichtbaren Probe-Reihe, mit Abstand
 * (`ROW_BACK`) für den Weg zurück. Beide in einem eigenen Stapelkontext (`.join-crowd`).
 */
export function JoinCarousel({ faces }: { faces: JoinFace[] }) {
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'row' | 'carousel'>('row');
  const keys = faceKeys(faces);
  const fresh = useFresh(keys);

  useLayoutEffect(() => {
    const el = box.current;
    const row = probe.current;
    if (!el || !row) return;
    const measure = () => {
      const need = row.scrollWidth;
      const have = el.clientWidth;
      setMode((m) => (m === 'row' ? (need <= have ? 'row' : 'carousel') : need <= have * ROW_BACK ? 'row' : 'carousel'));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="join-crowd" ref={box} aria-hidden>
      <div className="join-row join-row-probe" ref={probe}>
        {faces.map((face, i) => (
          <span key={keys[i]} className={`join-stage-face ${face.name ? 'is-named' : 'is-anonymous'}`}>
            {face.name}
          </span>
        ))}
      </div>
      {mode === 'row' ? <JoinRow faces={faces} keys={keys} fresh={fresh.set} /> : <Carousel faces={faces} keys={keys} fresh={fresh} />}
    </div>
  );
}

/**
 * Ruhige Reihe für wenige Personen: jeder Name dauerhaft als Pille, in Beitrittsreihenfolge
 * von links. Wer dazukommt, blendet am Ende ein und ist kurz (`NAME_MS`) mit Akzentrand
 * hervorgehoben; wer seinen Namen eingibt, wird an Ort und Stelle vom gestrichelten Kreis
 * zur Pille. Kein Zufall, kein Schieben – die übrigen gleiten nur, wenn sich davor etwas ändert.
 */
function JoinRow({ faces, keys, fresh }: { faces: JoinFace[]; keys: string[]; fresh: Set<string> }) {
  return (
    <div className="join-row">
      <AnimatePresence initial={false} mode="popLayout">
        {faces.map((face, i) => {
          const key = keys[i]!;
          return (
            <motion.span
              key={key}
              layout="position"
              className={`join-stage-face ${face.name ? 'is-named' : 'is-anonymous'} ${fresh.has(key) ? 'is-fresh' : ''}`}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.2 } }}
              transition={{ type: 'spring', stiffness: 260, damping: 28 }}
            >
              {face.name}
            </motion.span>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

/**
 * Neu dabei oder gerade benannt (nicht beim ersten Laden): Schlüssel mit Namen, die es
 * vorher nicht gab, für `NAME_MS`; `focus` = der zuletzt Dazugekommene (die Scheibe dreht
 * ihn nach vorn).
 */
function useFresh(keys: string[]): { set: Set<string>; focus: string | null } {
  const [set, setSet] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const timers = useRef(new Set<number>());
  const joined = keys.join('\n');
  useEffect(() => {
    const now = joined ? joined.split('\n') : [];
    const before = seen.current;
    seen.current = new Set(now);
    if (!before) return;
    const added = now.filter((k) => !before.has(k) && !k.startsWith('#'));
    if (added.length === 0) return;
    setSet((o) => new Set([...o, ...added]));
    setFocus(added[added.length - 1]!);
    const t = window.setTimeout(() => {
      timers.current.delete(t);
      setSet((o) => new Set([...o].filter((k) => !added.includes(k))));
    }, NAME_MS);
    timers.current.add(t);
  }, [joined]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending) window.clearTimeout(t);
    };
  }, []);
  return { set, focus };
}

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
 * Drehscheibe für viele Personen: Jeder Kreis sitzt auf einem Kreis von oben gesehen
 * (Winkel je Person); vorn groß und deckend, zu den Rändern kleiner und transparenter,
 * hinten unsichtbar. Passen alle vorn hin, steht die Scheibe still und mittig; sonst dreht
 * sie sich langsam. Wer dazukommt oder seinen Namen eingibt, zeigt kurz den Namen als Pille
 * (eine drehende Scheibe dreht ihn dafür nach vorn); nur solange sie dreht, öffnet sich
 * zwischendurch zufällig ein Kreis vorn. Positionen schreibt ein `requestAnimationFrame`
 * direkt ins DOM (kein React-Rendern je Bild). Bei reduzierter Bewegung steht die Scheibe.
 */
function Carousel({ faces, keys, fresh }: { faces: JoinFace[]; keys: string[]; fresh: { set: Set<string>; focus: string | null } }) {
  const box = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<number, HTMLSpanElement>());
  const [slots, setSlots] = useState(24);
  // Mehr Personen als Plätze auf der Scheibe: die jüngsten (dort springt man auf)
  const start = Math.max(0, faces.length - slots);
  const shown = faces.slice(start);
  const shownKeys = keys.slice(start);
  const { still } = angleStep(shown.length, slots);
  const random = useRandomPill(shown, shownKeys, !still && fresh.set.size === 0);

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

  // Drehung: Winkel der vordersten Stelle; drehend bringt `focus` den Neuzugang nach vorn.
  // Steht die Scheibe, bleibt sie mittig – sonst rutschte die Reihe hin und wieder zurück.
  const motionState = useRef({ base: 0, target: null as number | null, last: 0 });
  const latest = useRef({ count: shown.length, slots });
  latest.current.count = shown.length;
  latest.current.slots = slots;
  const focusIndex = fresh.focus ? shownKeys.indexOf(fresh.focus) : -1;
  useEffect(() => {
    if (focusIndex < 0 || still) return;
    const { step } = angleStep(shown.length, slots);
    // Winkel der Person = base + i·step → nach vorn (0) drehen, auf kürzestem Weg
    const s = motionState.current;
    const want = -focusIndex * step;
    const delta = Math.atan2(Math.sin(want - s.base), Math.cos(want - s.base));
    s.target = s.base + delta;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur bei neuem Fokus drehen
  }, [fresh.focus]);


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
    <div className="join-carousel" ref={box}>
      {shown.map((face, k) => {
        const key = shownKeys[k]!;
        const isOpen = (fresh.set.has(key) || random === key) && !!face.name;
        return (
          <span
            key={key}
            className="join-carousel-slot"
            data-open={isOpen ? '1' : undefined}
            ref={(node) => {
              if (!node) return;
              items.current.set(k, node);
              return () => {
                if (items.current.get(k) === node) items.current.delete(k);
              };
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
 * Zufällig zwischendurch eine Person vorn als Pille (für `NAME_MS`, etwa alle `RANDOM_MS`) –
 * nur solange die Scheibe dreht (`active`), bei sichtbarem Fenster und ohne andere offene
 * Pille; jede nur einmal, bis alle dran waren (je Anzeige der Folie). Rein im Browser.
 */
function useRandomPill(faces: JoinFace[], keys: string[], active: boolean): string | null {
  const [open, setOpen] = useState<string | null>(null);
  const shownNames = useRef(new Set<string>());
  const latest = useRef({ faces, keys, active });
  latest.current = { faces, keys, active };
  useEffect(() => {
    let close = 0;
    const tick = () => {
      const { faces, keys, active } = latest.current;
      if (!active || document.hidden) return;
      const named = keys.filter((_, i) => faces[i]?.name);
      if (named.length > 0 && named.every((k) => shownNames.current.has(k))) shownNames.current.clear();
      const front = [...document.querySelectorAll<HTMLElement>('.join-carousel-slot')]
        .map((node, k) => ({ key: keys[k], opacity: Number(node.style.opacity || 0) }))
        .filter(({ key, opacity }, k) => key && opacity > 0.75 && faces[k]?.name && !shownNames.current.has(key))
        .map(({ key }) => key!);
      if (front.length === 0) return;
      const key = front[Math.floor(Math.random() * front.length)]!;
      shownNames.current.add(key);
      setOpen(key);
      window.clearTimeout(close);
      close = window.setTimeout(() => setOpen(null), NAME_MS);
    };
    const interval = window.setInterval(tick, RANDOM_MS);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(close);
    };
  }, []);
  return open;
}
