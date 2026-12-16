import { X } from 'lucide-react';
import { PRESENTER_KEYS } from '../lib/presenterKeys.ts';
import './keys-help.css';

/**
 * Übersicht der Tasten (? bzw. H im Steuerpult und auf dem Beamer). Nur für die
 * Moderation sichtbar – im Beamer-Fenster liegt sie lokal über der Bühne, der
 * Zustand der Durchführung ändert sich nicht. Esc oder Klick daneben schließt.
 */
export function PresenterKeysHelp({ onClose }: { onClose: () => void }) {
  return (
    <div className="keys-help-backdrop" onClick={onClose}>
      <div className="keys-help" role="dialog" aria-modal="true" aria-labelledby="keys-help-title" onClick={(e) => e.stopPropagation()}>
        <div className="keys-help-head">
          <h2 id="keys-help-title">Tasten</h2>
          <button className="keys-help-close" onClick={onClose} aria-label="Schließen">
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
