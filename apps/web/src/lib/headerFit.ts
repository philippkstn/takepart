import { useCallback, useLayoutEffect, useRef } from 'react';

/** Stufen der Kopfzeile: volle Beschriftung, kurze, nur Symbole, ohne Titel und Folienzählung, ohne Logo */
const LEVELS = ['full', 'short', 'icon', 'tight', 'bare'] as const;
/** Schmaler darf ein abgeschnittener Titel nicht werden, bevor die Knöpfe kürzer werden */
const MIN_TITLE = 96;

/**
 * Kopfzeile, die ihre Knöpfe erst kürzt, wenn der Platz nicht reicht: Sie probiert die
 * Stufen nacheinander (`data-fit` am Element, CSS blendet die Beschriftungen aus) und nimmt
 * die erste, bei der nichts überläuft und der Titel nicht zu stark abgeschnitten ist.
 * Gemessen wird vor dem Zeichnen (kein Flackern), bei jeder Änderung und bei jeder Größenänderung.
 */
export function useHeaderFit<T extends HTMLElement>() {
  const node = useRef<T | null>(null);
  const fit = useCallback(() => {
    const el = node.current;
    if (!el) return;
    const title = el.querySelector<HTMLElement>('.p-title');
    const brand = el.querySelector<HTMLElement>('.p-brand');
    const logo = brand?.firstElementChild?.getBoundingClientRect();
    for (const level of LEVELS) {
      el.dataset.fit = level;
      // Das Logo schrumpft nicht mit: Läuft sein Bereich über, lägen die Knöpfe darauf
      const overflow = el.scrollWidth > el.clientWidth + 1 || (!!brand && !!logo && logo.width > brand.clientWidth + 1);
      // Ein knapper Titel allein nimmt nur die Beschriftungen – Titel und Zählung fallen erst bei Überlauf weg
      const squeezed = level !== 'icon' && !!title && title.scrollWidth > title.clientWidth && title.clientWidth < MIN_TITLE;
      // Vom Titel bliebe nur ein angeschnittener Buchstabe
      el.toggleAttribute('data-untitled', !!title && title.scrollWidth > title.clientWidth && title.clientWidth < 24);
      if (!overflow && !squeezed) return;
    }
  }, []);
  // Nach jedem Rendern: Knöpfe kommen und gehen (Dateien freigegeben, Gruppe …)
  useLayoutEffect(fit);
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback(
    (el: T | null) => {
      observer.current?.disconnect();
      node.current = el;
      if (!el) return;
      observer.current = new ResizeObserver(fit);
      observer.current.observe(el);
      fit();
    },
    [fit],
  );
}
