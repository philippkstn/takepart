import { isInteractive, type DisplayView, type HostCommand } from '@slides/shared';
import { useEffect, useRef, useState } from 'react';

/**
 * Tastenbelegung im Steuerpult und auf dem Beamer (angemeldet) – wie in PowerPoint,
 * damit auch Presenter („Clicker“) funktionieren, die nur Tastendrücke senden.
 * `PRESENTER_KEYS` ist zugleich die Übersicht (Taste ? bzw. H, `PresenterKeysHelp`).
 */
export const PRESENTER_KEYS: { keys: string[]; label: string }[] = [
  { keys: ['→', '↓', 'Leertaste', 'N'], label: 'Weiter (in einer Runde reihum: nächste Person)' },
  { keys: ['←', '↑', 'P'], label: 'Zurück' },
  { keys: ['Pos1', 'Ende'], label: 'Erste / letzte Folie' },
  { keys: ['Nummer', 'Enter'], label: 'Zu Folie springen' },
  { keys: ['B', '.'], label: 'Schwarzbild' },
  { keys: ['W', ','], label: 'Weißbild' },
  { keys: ['Z'], label: 'Pause (10 Minuten) starten / beenden' },
  { keys: ['T'], label: 'Countdown der Folie starten' },
  { keys: ['+'], label: 'Laufenden Countdown um 1 Minute verlängern' },
  { keys: ['E'], label: 'Ergebnisse zeigen / verbergen' },
  { keys: ['S'], label: 'Antworten schließen / wieder öffnen' },
  { keys: ['J'], label: 'Beitritt groß zeigen / ausblenden' },
  { keys: ['Q'], label: 'QR-Code in der Ecke (bei Verbindungsabbrüchen) aus / an' },
  { keys: ['R'], label: 'Rangliste zeigen / ausblenden' },
  { keys: ['L'], label: 'Reihenfolge (reihum) groß zeigen / ausblenden' },
  { keys: ['Esc'], label: 'Oberste Einblendung schließen (Schwarzbild, großer Beitrag, Name, Liste, Rangliste, Beitritt)' },
  { keys: ['?', 'H'], label: 'Diese Übersicht' },
];

/** Was Esc schließt – die oberste Einblendung zuerst */
function escapeCommand(view: DisplayView): HostCommand | null {
  if (view.blank) return { action: 'blank', mode: null };
  if (view.spotlight) return { action: 'spotlight', postId: null };
  if (view.picked) return { action: 'pick-hide' };
  if (view.turns?.shown) return { action: 'turns-show', visible: false };
  if (view.leaderboard) return { action: 'leaderboard', visible: false };
  if (view.showJoin) return { action: 'join', visible: false };
  return null;
}

/** Befehl zu einer Taste (ohne Weiter/Zurück/Ziffern) – `null` = Taste nicht belegt bzw. hier ohne Wirkung */
export function keyCommand(key: string, view: DisplayView): HostCommand | null {
  const slide = view.slide;
  switch (key) {
    case 'b':
    case 'B':
    case '.':
      return { action: 'blank', mode: view.blank === 'black' ? null : 'black' };
    case 'w':
    case 'W':
    case ',':
      return { action: 'blank', mode: view.blank === 'white' ? null : 'white' };
    case 'z':
    case 'Z':
      return view.pause ? { action: 'pause-end' } : { action: 'pause-start', seconds: 600, question: true };
    case 't':
    case 'T':
      return slide && !view.countdown ? { action: 'countdown-slide', slideId: slide.id } : null;
    case '+':
      return view.countdown ? { action: 'countdown-extend', seconds: 60 } : null;
    case 'e':
    case 'E':
      return { action: 'results', visible: !view.resultsVisible };
    case 's':
    case 'S':
      return slide && isInteractive(slide.type) ? { action: 'lock', slideId: slide.id, locked: !view.locked } : null;
    case 'j':
    case 'J':
      return { action: 'join', visible: !view.showJoin };
    case 'q':
    case 'Q':
      return { action: 'rejoin-hint', enabled: !view.rejoin };
    case 'r':
    case 'R':
      return { action: 'leaderboard', visible: !view.leaderboard };
    case 'l':
    case 'L':
      return view.turns ? { action: 'turns-show', visible: !view.turns.shown } : null;
    case 'Escape':
      return escapeCommand(view);
    case 'Home':
      return { action: 'jump', index: 0, edge: true };
    case 'End':
      return { action: 'jump', index: -1, edge: true };
  }
  return null;
}

/**
 * Tasten und Presenter. `view` = aktuelle Beamer-Ansicht (Steuerpult: `view.display`) –
 * daraus ergeben sich die Umschalter (an → aus). Liefert, ob die Übersicht offen ist.
 */
export function usePresenterKeys(
  send: ((cmd: HostCommand) => unknown) | null,
  view: DisplayView | null | undefined,
  extra?: (e: KeyboardEvent) => boolean,
): { help: boolean; closeHelp: () => void; toggleHelp: () => void } {
  // Aktuelle Werte für den einmal registrierten Listener
  const latest = useRef({ send, view, extra });
  latest.current = { send, view, extra };
  const digits = useRef({ value: '', at: 0 });
  const [help, setHelp] = useState(false);
  const helpRef = useRef(help);
  helpRef.current = help;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { send, view, extra } = latest.current;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      if (extra?.(e)) return;
      if (e.key === '?' || e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        setHelp((h) => !h);
        return;
      }
      if (helpRef.current && e.key === 'Escape') {
        e.preventDefault();
        setHelp(false);
        return;
      }
      if (!send || !view) return;
      // Esc schließt zuerst offene Menüs/Dialoge im Steuerpult – dann nichts auf dem Beamer
      if (e.key === 'Escape' && (e.defaultPrevented || document.querySelector('[role="menu"], [role="dialog"], [aria-modal="true"]'))) return;

      const run = (cmd: HostCommand) => {
        e.preventDefault();
        void send(cmd);
      };

      if (/^[0-9]$/.test(e.key)) {
        const now = Date.now();
        const d = digits.current;
        d.value = (now - d.at < 2000 ? d.value : '') + e.key;
        d.at = now;
        return;
      }
      if (e.key === 'Enter' && digits.current.value && Date.now() - digits.current.at < 2000) {
        const n = Number(digits.current.value);
        digits.current.value = '';
        if (n >= 1) run({ action: 'jump', index: n - 1 });
        return;
      }
      digits.current.value = '';
      // Leertaste/Enter auf einem fokussierten Knopf lösen diesen aus
      if ((e.key === ' ' || e.key === 'Enter') && target?.closest('button, a, summary')) return;

      switch (e.key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
        case ' ':
        case 'Enter':
        case 'n':
        case 'N':
          return run({ action: 'step', delta: 1 });
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
        case 'Backspace':
        case 'p':
        case 'P':
          return run({ action: 'step', delta: -1 });
      }
      const cmd = keyCommand(e.key, view);
      if (cmd) run(cmd);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return { help, closeHelp: () => setHelp(false), toggleHelp: () => setHelp((h) => !h) };
}
