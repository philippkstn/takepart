import { CloudAlert, CloudCheck, CloudDownload } from 'lucide-react';

/**
 * Vorrat für den Offline-Modus als kleines, blasses Symbol hinter dem Titel, erklärt im Tooltip: Sind alle
 * Folien im Browser, geht der Vortrag bei einem Netzausfall weiter – den Beamer erreicht das nur im selben
 * Browser (nur dann warnt das Symbol in Farbe).
 */
export function OfflineStatus({
  images,
  beamerHere,
  displays,
}: {
  images: { done: number; total: number } | null;
  beamerHere: boolean;
  displays: number;
}) {
  const ready = !!images && images.done >= images.total;
  const warn = ready && displays > 0 && !beamerHere;
  const [title, text] = !ready
    ? [
        'Offline-Modus wird vorbereitet',
        images ? `${images.done} von ${images.total} Folienbildern geladen.` : 'Die Folien werden in diesen Browser geladen.',
      ]
    : warn
      ? [
          'Beamer nicht offline bereit',
          'Er läuft in einem anderen Browser oder auf einem anderen Gerät und bliebe bei einem Netzausfall stehen. Öffne ihn über „Beamer & Link“ in diesem Browser.',
        ]
      : ['Offline bereit', 'Fällt das Netz aus, kannst du weiterblättern. Alle Folien sind in diesem Browser geladen.'];
  const Icon = !ready ? CloudDownload : warn ? CloudAlert : CloudCheck;
  return (
    <button
      type="button"
      className={`offline-status ${warn ? 'is-warn' : ''}`}
      aria-label={title}
      title={`${title}\n${text}`}
      data-tip="tap"
      // Kein Fokus per Maus: Auf einem fokussierten Knopf blättert die Leertaste nicht mehr
      onMouseDown={(e) => e.preventDefault()}
    >
      <Icon />
    </button>
  );
}
