import { X } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { PRESENTER_KEYS } from '../lib/presenterKeys.ts';
import { useDialog } from '../lib/useDialog.ts';
import './keys-help.css';

/**
 * Übersicht der Tasten (? bzw. H im Steuerpult und auf dem Beamer). Nur für die
 * Moderation sichtbar – im Beamer-Fenster liegt sie lokal über der Bühne, der
 * Zustand der Durchführung ändert sich nicht. Esc oder Klick daneben schließt.
 */
export function PresenterKeysHelp({ onClose }: { onClose: () => void }) {
  const dialog = useDialog(onClose);
  // Im Dialog hören die Presenter-Tasten nicht zu – dieselbe Taste schließt die Übersicht trotzdem wieder
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !['?', 'h', 'H'].includes(e.key)) return;
    e.preventDefault();
    onClose();
  };
  return (
    <div className="keys-help-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        className="keys-help"
        role="dialog"
        aria-modal="true"
        aria-labelledby="keys-help-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="keys-help-head">
          <h2 id="keys-help-title">Tasten</h2>
          <button className="keys-help-close" onClick={onClose} aria-label="Schließen" autoFocus>
            <X />
          </button>
        </div>
        <dl className="keys-help-list">
          {PRESENTER_KEYS.map(({ keys, label }) => (
            <div key={label}>
              <dt>
                {keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
