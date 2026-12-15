import { useEffect, useRef } from 'react';
import { editorOwnsKeys } from './useEditorUndo.ts';

/**
 * Zwischenablage für Folien im Editor (⌘/Strg+C, ⌘/Strg+V): nur ein Verweis
 * (Präsentation + Folien-IDs) im localStorage – so geht es über Tabs und
 * Präsentationen hinweg, ohne Berechtigungsabfrage des Browsers. Die Folien selbst
 * liest der Server beim Einfügen (`POST …/slides/paste`) und prüft dort das Recht.
 */
export interface SlideClip {
  from: number;
  ids: number[];
}

const KEY = 'takepart-slide-clipboard';

export function readSlideClip(): SlideClip | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SlideClip> | null;
    if (!v || typeof v.from !== 'number' || !Array.isArray(v.ids) || v.ids.length === 0) return null;
    if (!v.ids.every((id) => typeof id === 'number')) return null;
    return { from: v.from, ids: v.ids };
  } catch {
    return null;
  }
}

export function writeSlideClip(clip: SlideClip) {
  try {
    localStorage.setItem(KEY, JSON.stringify(clip));
  } catch {
    // Privater Modus ohne Speicher: dann eben ohne Zwischenablage
  }
}

/** Markierter Text auf der Seite – dann gehört ⌘C dem Browser */
const hasTextSelection = () => {
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed && sel.toString().trim() !== '';
};

/**
 * Tasten ⌘/Strg+C und ⌘/Strg+V außerhalb von Textfeldern und Dialogen.
 * `copy` liefert die zu kopierenden Folien (oder nichts), `paste` fügt ein.
 */
export function useSlideClipboardKeys({ copy, paste }: { copy: (() => number[] | null) | null; paste: ((clip: SlideClip) => void) | null }) {
  const ref = useRef({ copy, paste });
  useEffect(() => {
    ref.current = { copy, paste };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k !== 'c' && k !== 'v') return;
      if (editorOwnsKeys(e.target)) return;
      if (k === 'c') {
        if (!ref.current.copy || hasTextSelection()) return;
        const ids = ref.current.copy();
        if (ids) e.preventDefault();
      } else {
        const clip = readSlideClip();
        if (!ref.current.paste || !clip) return;
        e.preventDefault();
        ref.current.paste(clip);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
