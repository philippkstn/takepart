import type { ReactNode } from 'react';

/**
 * Knopf zum Abschicken; beim Ändern einer schon abgeschickten Antwort steht „Abbrechen“ davor –
 * zurück zur bisherigen Antwort. `sticky` wie `.board-submit`: bei langen Listen immer erreichbar.
 */
export function SubmitRow({ onCancel, sticky = false, children }: { onCancel?: () => void; sticky?: boolean; children: ReactNode }) {
  if (!onCancel) return <>{children}</>;
  return (
    <div className={`p-submit ${sticky ? 'is-sticky' : ''}`}>
      <button type="button" className="btn btn-ghost btn-large" onClick={onCancel}>
        Abbrechen
      </button>
      {children}
    </div>
  );
}
