import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Tastatur und Fokus aller Dialoge der Verwaltung an einer Stelle: Escape schließt genau den obersten,
 * Tab bleibt darin, beim Öffnen liegt der Fokus im Dialog und beim Schließen wieder auf dem Auslöser.
 * Die offenen Dialoge liegen auf einem Stapel – der zuletzt geöffnete ist der oberste.
 */
interface OpenDialog {
  box: HTMLElement;
  /** Wohin der Fokus nach dem Schließen geht: der Auslöser, sonst der des Dialogs, in dem er lag */
  openers: HTMLElement[];
  close: RefObject<(() => void) | null>;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]';
const stack: OpenDialog[] = [];
/**
 * Worauf zuletzt geklickt oder getippt wurde – der Auslöser des nächsten Dialogs. Nicht `document.activeElement`:
 * Das ist oft ein Menüeintrag (verschwindet mit dem Menü) oder ein Feld, das sich per `autoFocus` den Fokus
 * geholt hat, und in Safari bekommen Knöpfe beim Klicken gar keinen.
 */
let lastUsed: HTMLElement | null = null;

const inMenu = (el: Element | null) => !!el?.closest('[role="menu"]');

/** Mit Tab erreichbare Elemente – ohne gesperrte, ausgeblendete und solche in zugeklappten `<details>` */
const tabbable = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) =>
      el.tabIndex >= 0 && !el.matches(':disabled') && (el.checkVisibility?.({ visibilityProperty: true }) ?? el.offsetParent !== null),
  );

function openersNow(): HTMLElement[] {
  if (!lastUsed) return [];
  const below = stack.findLast((d) => d.box.contains(lastUsed));
  return [lastUsed, ...(below?.openers ?? [])];
}

/** Fokus zurückgeben – nur, wenn er mit dem Dialog verloren ging, und nie hinter einen noch offenen */
function giveBack(openers: HTMLElement[]) {
  if (document.activeElement && document.activeElement !== document.body) return;
  const top = stack.at(-1);
  for (const el of openers) {
    if (!el.isConnected || (top && !top.box.contains(el))) continue;
    el.focus({ preventScroll: true });
    if (document.activeElement === el) return;
  }
  // Auslöser weg oder gesperrt, aber darunter ist noch ein Dialog offen: dort bleiben
  top?.box.focus({ preventScroll: true });
}

function onKeyCapture(e: KeyboardEvent) {
  const active = document.activeElement;
  const top = stack.at(-1);
  if (active instanceof HTMLElement && active !== document.body) {
    if (!inMenu(active)) lastUsed = active;
  } else if (!top) lastUsed = null; // im Dialog nur verloren, z. B. beim Speichern gesperrter Knopf
  if (!top) return;
  const inside = e.target instanceof Node && top.box.contains(e.target);
  if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const items = tabbable(top.box);
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (inside && active !== edge && active !== top.box && items.length > 0) return;
    e.preventDefault();
    (e.shiftKey ? items.at(-1) : items[0])?.focus();
  } else if (!inside && e.key !== 'Escape') {
    // Fokus verloren (z. B. Knopf verschwunden): Tasten gehören trotzdem nicht der Seite dahinter
    e.stopPropagation();
  }
}

// Erst in der Bubble-Phase am Fenster: Suche im Einfügen-Dialog, Menüs und Rückfragen haben Vorrang mit ihrem Escape
function onKey(e: KeyboardEvent) {
  const top = stack.at(-1);
  if (!top || e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  e.preventDefault();
  if (!e.repeat) top.close.current?.();
}

window.addEventListener('keydown', onKeyCapture, true);
window.addEventListener('keydown', onKey);
// `click` zusätzlich für Vorlesehilfen, die ohne Zeiger und Taste auslösen
for (const type of ['pointerdown', 'click'] as const) {
  document.addEventListener(
    type,
    (e) => {
      if (e.isTrusted && e.target instanceof Element && !inMenu(e.target)) lastUsed = e.target.closest<HTMLElement>(FOCUSABLE);
    },
    { capture: true, passive: true },
  );
}

/**
 * Für jeden Dialog: Rückgabe als `ref` an das Element mit `role="dialog"`. `onClose` = `null`, solange er sich
 * nicht schließen lässt (z. B. während eines Abgleichs). Das erste Feld bestimmt `autoFocus`, sonst das erste
 * bedienbare Element.
 */
export function useDialog(onClose: (() => void) | null): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Beim ersten Rendern gemerkt: Danach hat `autoFocus` den Fokus schon verschoben
  const [openers] = useState(openersNow);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Klick auf Text im Dialog lässt den Fokus darin (sonst fiele er auf die Seite, und Tasten blätterten)
    el.tabIndex = -1;
    el.style.outline = 'none';
    const entry: OpenDialog = { box: el, openers, close };
    stack.push(entry);
    if (!el.contains(document.activeElement)) (tabbable(el)[0] ?? el).focus({ preventScroll: true });
    return () => {
      stack.splice(stack.indexOf(entry), 1);
      // Erst wenn React fertig ist: Folgt gleich der nächste Dialog, behält der den Fokus
      queueMicrotask(() => giveBack(openers));
    };
  }, [openers]);

  return box;
}
