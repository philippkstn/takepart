import { CloudAlert, CloudCheck, CloudDownload, type LucideIcon } from 'lucide-react';
import { useSavedState } from '../../lib/offlineStore.ts';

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
  return <StatusIcon icon={!ready ? CloudDownload : warn ? CloudAlert : CloudCheck} title={title} text={text} warn={warn} />;
}

/** Im Editor: Ist die Präsentation, wie sie jetzt ist, in diesem Browser gespeichert? */
export function SavedStatus({ presentationId, updatedAt }: { presentationId: number; updatedAt: string }) {
  const state = useSavedState(presentationId, updatedAt);
  if (state?.ready)
    return <StatusIcon icon={CloudCheck} title="Offline bereit" text="Lässt sich in diesem Browser auch ohne Netz öffnen und starten." />;
  return (
    <StatusIcon
      icon={CloudDownload}
      title="Wird für offline gespeichert"
      text={`${state ? `${state.done} von ${state.total} Bildern geladen. ` : ''}Bleib so lange online, sonst fehlen ohne Netz Bilder oder die letzten Änderungen.`}
      progress={state ? `${state.done}/${state.total}` : undefined}
    />
  );
}

function StatusIcon({
  icon: Icon,
  title,
  text,
  warn = false,
  progress,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  warn?: boolean;
  progress?: string;
}) {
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
      {progress && <span className="tabular">{progress}</span>}
    </button>
  );
}
