import { useState, type ReactNode } from 'react';
import { errorMessage, NO_CONNECTION, statusMessage } from '../../lib/api.ts';
import { BusyIcon, useToast } from '../ui.tsx';

/** Dateiname aus `Content-Disposition` (`filename*` mit UTF-8 vor `filename`) */
function fileNameOf(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (utf8) {
    try {
      return decodeURIComponent(utf8);
    } catch {
      /* unten weiter */
    }
  }
  return /filename="?([^";]+)"?/i.exec(header)?.[1] ?? fallback;
}

/** Datei per fetch laden und unter dem Namen des Servers speichern (wirft bei Fehlern) */
export async function downloadFile(href: string, fallbackName: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(href, { credentials: 'same-origin' });
  } catch {
    throw new Error(NO_CONNECTION);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? statusMessage(res.status));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileNameOf(res.headers.get('Content-Disposition'), fallbackName);
  document.body.append(link);
  link.click();
  link.remove();
  // Erst nach dem Start des Downloads freigeben
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Download, der zeigt, dass gerade gearbeitet wird: Der Server baut Exporte erst beim Abruf
 * (bei großen Präsentationen einige Sekunden) – ein reiner Link gäbe so lange keine Rückmeldung.
 * Lädt per fetch, zeigt währenddessen einen Spinner statt des Symbols und speichert die Datei
 * unter dem Namen, den der Server schickt. Fehler kommen als Hinweis statt als Fehlerseite.
 */
export function DownloadButton({
  href,
  icon,
  children,
  busyLabel,
  fallbackName,
  className = 'btn',
  title,
  ariaLabel,
}: {
  href: string;
  icon: ReactNode;
  children?: ReactNode;
  /** Text während des Ladens (nur bei Knöpfen mit Text) */
  busyLabel?: string;
  fallbackName: string;
  className?: string;
  title?: string;
  ariaLabel?: string;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await downloadFile(href, fallbackName);
    } catch (err) {
      toast(`Export fehlgeschlagen: ${errorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" className={className} onClick={() => void download()} disabled={busy} title={title} aria-label={ariaLabel}>
      <BusyIcon busy={busy}>{icon}</BusyIcon>
      {children !== undefined && (busy && busyLabel ? busyLabel : children)}
    </button>
  );
}
