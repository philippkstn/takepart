import { useEffect, useRef, type ReactNode } from 'react';

export interface ActionMenuItem {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
  hint?: string;
  disabled?: boolean;
}

/** Lage eines Menüs unter einem Knopf (öffnet darüber, wenn unten kein Platz ist) */
export function menuBelow(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 4, above: r.top - 4 };
}

/** Wie `menuBelow`, aber rechtsbündig zum Knopf (Knöpfe am rechten Rand) */
export function menuBelowRight(el: HTMLElement, width = 240) {
  const r = el.getBoundingClientRect();
  return { x: Math.max(8, r.right - width), y: r.bottom + 4, above: r.top - 4 };
}

/**
 * Aufklappmenü: Aktionen einer Folie (Rechtsklick, „…“), Import, „…“ je Präsentation, Archiv und
 * Beamer-Links im Steuerpult. Schließt bei Escape, Klick daneben, Scrollen, Fenstergröße.
 */
export function ActionMenu({
  x,
  y,
  above,
  items,
  onClose,
}: {
  x: number;
  y: number;
  /** Unterkante, falls das Menü unten keinen Platz hat und über dem Knopf aufgehen soll */
  above?: number;
  items: ActionMenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof PointerEvent && ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    window.addEventListener('pointerdown', close);
    // Im Capture-Modus: Tasten (Pfeile, Escape) gehören dem Menü, nicht dem Blättern im Steuerpult
    const keys = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(at + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
        return;
      }
      close(e);
    };
    window.addEventListener('keydown', keys, true);
    // Nur echtes Scrollen schließt – nicht das Nachrutschen der Seite, wenn eine andere Folie geöffnet wird
    window.addEventListener('wheel', onClose, { passive: true });
    window.addEventListener('touchmove', onClose, { passive: true });
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    ref.current?.querySelector('button')?.focus();
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('wheel', onClose);
      window.removeEventListener('touchmove', onClose);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  // Am Fensterrand nach innen klappen
  const height = 40 * items.length + 8;
  const top =
    y + height <= window.innerHeight - 8
      ? y
      : above !== undefined && above - height >= 8
        ? above - height
        : window.innerHeight - height - 8;
  const style = { left: Math.min(x, window.innerWidth - 240), top: Math.max(8, top) };
  return (
    <div ref={ref} className="context-menu" role="menu" style={style}>
      {items.map((it) => (
        <button
          key={it.label}
          role="menuitem"
          className={it.danger ? 'is-danger' : ''}
          disabled={it.disabled}
          onClick={() => {
            onClose();
            it.run();
          }}
        >
          {it.icon}
          <span className="grow">{it.label}</span>
          {it.hint && <kbd className="menu-hint">{it.hint}</kbd>}
        </button>
      ))}
    </div>
  );
}
