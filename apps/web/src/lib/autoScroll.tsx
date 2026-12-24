import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { animateDenseSwitch } from './denseSwitch.ts';

/** Pause oben und unten, bevor es weitergeht */
const PAUSE_MS = 3500;
/** Lesetempo beim Scrollen */
const PX_PER_SECOND = 40;

/**
 * Ergebnisse, die nicht auf die Bühne passen, langsam durchscrollen: oben
 * verweilen, nach unten gleiten, unten verweilen, zurück nach oben – in einer
 * Schleife, solange der Inhalt zu hoch ist. Bei reduzierter Bewegung springt die
 * Ansicht seitenweise statt zu gleiten.
 */
export function useAutoScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let timer = 0;
    let stopped = false;
    const overflow = () => el.scrollHeight - el.clientHeight;

    const wait = (ms: number, next: () => void) => {
      timer = window.setTimeout(next, ms);
    };
    const toTop = () => {
      el.scrollTop = 0;
      wait(PAUSE_MS, down);
    };
    const down = () => {
      if (stopped) return;
      if (overflow() <= 4) return wait(PAUSE_MS, down);
      if (reduced) {
        // Seitenweise springen
        const next = Math.min(overflow(), el.scrollTop + el.clientHeight * 0.8);
        el.scrollTop = next;
        return wait(PAUSE_MS, next >= overflow() - 1 ? toTop : down);
      }
      let last = performance.now();
      // Eigene Position: scrollTop wird auf ganze Pixel gerundet, kleine Schritte gingen verloren
      let pos = el.scrollTop;
      const step = (now: number) => {
        if (stopped) return;
        pos = Math.min(overflow(), pos + ((now - last) / 1000) * PX_PER_SECOND);
        el.scrollTop = pos;
        last = now;
        if (el.scrollTop >= overflow() - 1) return wait(PAUSE_MS, toTop);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    wait(PAUSE_MS, down);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  return ref;
}

/** Säulen: Mindestbreite je Säule in em – darunter wird die Beschriftung unlesbar */
const MIN_PILLAR_EM = 4.5;
/** Mehr Säulen nebeneinander sind nicht mehr lesbar – dann bleibt die Liste und scrollt */
const MAX_PILLARS = 6;
/** Kleinster Maßstab der Wortwolke – darunter wäre sie auf dem Beamer nicht mehr lesbar */
const MIN_CLOUD_SCALE = 0.2;
/** Kleinster Maßstab der Namen unter „Fertig“ (Aufgaben) – reicht er nicht, scrollt die Spalte */
const MIN_NAMES_SCALE = 0.6;
/** Bereiche, deren Schrift stufenlos schrumpft */
const SCALED = ':scope > .wordcloud, :scope > .task-finished';
/**
 * Wortwolke: Müsste sie unter der normalen Überschrift stärker schrumpfen als auf den ersten
 * Wert, macht der Kopf Platz; zurück erst ab dem zweiten – der Maßstab schwankt mit jeder
 * Stimme, ohne Abstand klappte die Überschrift hin und her.
 */
const COMPACT_CLOUD = { below: 0.8, until: 0.95 };
/** Spaltenbreite in CSS-Pixeln, aus der sich die Spaltenzahl im dichten Modus ergibt */
const DENSE_COLUMN_PX = 440;
/** Spaltenzahl, für die die normale Kartengröße gedacht ist – mehr Spalten verkleinern im selben Verhältnis */
const DENSE_BASE_COLUMNS = 3;
/** Neue Beiträge ändern noch kurz ihre Höhe (Einblenden, Schrift) – danach am Endstand nachmessen */
const SETTLE_MS = 650;

/** Darstellung eines Ergebnisbereichs, abgelesen von den CSS-Regeln in `stage.css` und `board.css` */
interface Fit {
  /** Balken als Säulen nebeneinander (`data-layout="columns"`) */
  columns: boolean;
  /** Karten, Gruppen, Felder enger (`data-dense`) */
  dense: boolean;
  /** Kopf der Folie macht Platz: Aufgabe weg, Überschrift kleiner (`data-compact`) */
  compact: boolean;
  /** Maßstab der Wortwolke bzw. der Namen unter „Fertig“ (`--cloud-scale`) */
  scale: number;
}
const NORMAL: Fit = { columns: false, dense: false, compact: false, scale: 1 };

function write(el: HTMLElement, fit: Fit) {
  if (fit.columns) el.dataset.layout = 'columns';
  else delete el.dataset.layout;
  el.toggleAttribute('data-dense', fit.dense);
  el.toggleAttribute('data-compact', fit.compact);
  if (fit.scale < 1) el.style.setProperty('--cloud-scale', String(fit.scale));
  else el.style.removeProperty('--cloud-scale');
}

/**
 * Messen ohne Bewegung: `is-measuring` (stage.css) nimmt Übergänge und laufende
 * Transformationen weg. Sonst zählte ein gerade gleitendes oder zoomendes Element als
 * Überlauf – eine Wortwolke fiele mitten in der Animation auf die kleinste Schrift.
 */
function measuring<T>(el: HTMLElement, measure: () => T): T {
  el.classList.add('is-measuring');
  try {
    return measure();
  } finally {
    // Endstand berechnen lassen, bevor Übergänge wieder gelten – sonst liefen sie bei jeder Messung an
    void el.offsetHeight;
    el.classList.remove('is-measuring');
  }
}

/** Größter Maßstab, bei dem nichts übersteht (Intervallschachtelung; die Wortgrößen sind em-relativ) */
function cloudScale(el: HTMLElement, min = MIN_CLOUD_SCALE, width = true): number {
  const fits = () => el.scrollHeight - el.clientHeight <= 1 && (!width || el.scrollWidth - el.clientWidth <= 1);
  el.style.removeProperty('--cloud-scale');
  if (fits()) return 1;
  let lo = min;
  let hi = 1;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    el.style.setProperty('--cloud-scale', String(mid));
    if (fits()) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Passende Darstellung bestimmen – immer vom Normalzustand (samt normalem Kopf) aus, damit
 * die eigene Änderung beim nächsten Messen dasselbe Ergebnis liefert:
 *  - Wortwolke: verkleinern; würde sie zu klein, erst den Kopf kompakt machen.
 *  - Namen unter „Fertig“: verkleinern.
 *  - Balken: Kopf kompakt; passt die Liste dann noch nicht, Säulen nebeneinander (höchstens
 *    `MAX_PILLARS`, bei genug Breite) – nach Möglichkeit wieder unter dem normalen Kopf.
 *  - Übriges (Karten, Gruppen, Felder, Antworten): dichter setzen (2–5 Spalten nach der echten
 *    Breite), dann den Kopf kompakt.
 * Reicht das nicht, scrollt der Bereich (useAutoScroll).
 */
function chooseFit(el: HTMLElement, was: Fit): Fit {
  const overflows = () => el.scrollHeight - el.clientHeight > 4;
  const tryFit = (change: Partial<Fit>) => {
    fit = { ...fit, ...change };
    write(el, fit);
  };
  let fit = NORMAL;
  write(el, fit);

  if (el.querySelector(':scope > .wordcloud')) {
    const scale = cloudScale(el);
    if (scale >= (was.compact ? COMPACT_CLOUD.until : COMPACT_CLOUD.below)) return { ...fit, scale };
    tryFit({ compact: true });
    return { ...fit, scale: cloudScale(el) };
  }
  // Namen unter „Fertig“: nur kleiner, der Kopf bleibt (dort steht der Auftrag). Nur die Höhe
  // zählt – die Spalte schiebt sich gerade erst auf, zu lange Namen kürzt das CSS
  if (el.querySelector(':scope > .task-finished')) return { ...fit, scale: cloudScale(el, MIN_NAMES_SCALE, false) };
  if (!overflows()) return fit;

  const bars = el.querySelector(':scope > .bars')?.children.length ?? 0;
  if (bars > 0) {
    tryFit({ compact: true });
    const width = el.clientWidth / (parseFloat(getComputedStyle(el).fontSize) || 16);
    if (overflows() && bars >= 2 && bars <= MAX_PILLARS && width / bars >= MIN_PILLAR_EM) {
      // Säulen kommen mit wenig Höhe aus – dann darf der normale Kopf stehen bleiben
      tryFit({ columns: true, compact: false });
      if (overflows()) tryFit({ compact: true });
    }
    return fit;
  }
  tryFit({ dense: true });
  if (overflows()) tryFit({ compact: true });
  return fit;
}

/** Beobachtet Größe und Inhalt und misst im nächsten Bild sowie am Ende der Einblendungen */
function observeFit(el: HTMLElement, fit: () => void): () => void {
  let frame = 0;
  let timer = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = requestAnimationFrame(fit);
    timer = window.setTimeout(fit, SETTLE_MS);
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(el);
  // Ergebnisse erscheinen oft erst nach dem Container (aufgedeckt, Quiz aufgelöst)
  const mutation = new MutationObserver(schedule);
  mutation.observe(el, { childList: true, subtree: true, characterData: true });
  void document.fonts?.ready.then(schedule);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    resize.disconnect();
    mutation.disconnect();
  };
}

function useStageFit(ref: RefObject<HTMLElement | null>) {
  const current = useRef(NORMAL);
  const run = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const was = current.current;
    const cols = Math.min(5, Math.max(2, Math.round(el.clientWidth / DENSE_COLUMN_PX)));
    el.style.setProperty('--stage-cols', String(cols));
    el.style.setProperty('--cols-scale', String(Math.min(1, DENSE_BASE_COLUMNS / cols)));
    const next = measuring(el, () => {
      const fit = chooseFit(el, was);
      write(el, was);
      return fit;
    });
    current.current = next;
    if (next.dense !== was.dense || next.compact !== was.compact) animateDenseSwitch(el, () => write(el, next));
    else measuring(el, () => write(el, next));
  }, [ref]);
  // Wortwolke (und Namen unter „Fertig“) noch vor dem Zeichnen anpassen: `layout` (motion) misst erst danach und
  // gleitet dann gleich zur endgültigen Größe, statt dass die Wolke hinterher springt
  useLayoutEffect(() => {
    if (ref.current?.querySelector(SCALED)) run();
  });
  useEffect(() => (ref.current ? observeFit(ref.current, run) : undefined), [ref, run]);
}

/** Wolke im Satz-Spiel: so weit verkleinern, dass nichts übersteht (`--cloud-scale`, stage.css) */
export function useCloudFit(ref: RefObject<HTMLElement | null>, selector: string) {
  const run = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    measuring(el, () => write(el, { ...NORMAL, scale: el.querySelector(selector) ? cloudScale(el) : 1 }));
  }, [ref, selector]);
  useLayoutEffect(run);
  useEffect(() => (ref.current ? observeFit(ref.current, run) : undefined), [ref, run]);
}

/**
 * Ergebnisbereich der Bühne: verkleinert Wortwolken, setzt Balken nebeneinander,
 * verdichtet Karten auf 2–5 Spalten, macht den Kopf der Folie kompakt und scrollt
 * erst dann automatisch. Nichts auf der Bühne wird abgeschnitten.
 */
export function ScrollingResults({ className = 'stage-results', children }: { className?: string; children: ReactNode }) {
  const ref = useAutoScroll<HTMLDivElement>();
  useStageFit(ref);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
