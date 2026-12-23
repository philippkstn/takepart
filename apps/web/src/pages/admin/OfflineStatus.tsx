import { CloudCheck, CloudDownload } from 'lucide-react';

/**
 * Vorrat für den Offline-Modus als Symbol wie der Beamer-Zustand (Text im Tooltip): Sind alle Folien im
 * Browser, geht der Vortrag bei einem Netzausfall weiter – den Beamer erreicht das nur im selben Browser.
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
  const elsewhere = displays > 0 && !beamerHere;
  const title = !images
    ? 'Offline-Modus: Folien werden geladen'
    : !ready
      ? `Offline-Modus: ${images.done} von ${images.total} Folienbildern geladen`
      : elsewhere
        ? 'Offline bereit, aber nur dieses Steuerpult: Der Beamer läuft in einem anderen Browser oder auf einem anderen Gerät und bliebe bei einem Netzausfall stehen'
        : 'Offline bereit – fällt das Netz aus, geht das Blättern weiter';
  const Icon = ready ? CloudCheck : CloudDownload;
  return (
    <span className={`status-icon ${!ready ? 'is-off' : elsewhere ? 'is-warn' : 'is-good'}`} title={title} aria-label={title} role="status">
      <Icon />
    </span>
  );
}
