import type { Slide } from '@slides/shared';
import { BusyIcon } from '../ui.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link2, RefreshCw, Unlink, X } from 'lucide-react';
import { useState } from 'react';
import { useDialog } from '../../lib/useDialog.ts';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { syncFromGoogle, type SyncProgress, type SyncResult } from '../../lib/sourceSync.ts';
import { useConfirm } from '../../components/ConfirmDialog.tsx';

export interface SourceInfo {
  kind: 'google' | 'file';
  /** Google: Link auf die Präsentation */
  url: string | null;
  /** PowerPoint: Name der zuletzt abgeglichenen Datei */
  name: string | null;
  autoSync: boolean;
  syncedHash: string | null;
  syncedAt: string | null;
  checkedAt: string | null;
  changed: boolean;
  error: string | null;
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie';

/** `send`: aus Sicht des PowerPoint-Add-ins (die Präsentation wurde zu TakePart geschickt) */
export function syncSummary(r: SyncResult, kind: SourceInfo['kind'] = 'google', send = false): string {
  const label = kind === 'file' ? 'PowerPoint' : 'Google Slides';
  if (r.noChange) return send ? 'TakePart ist schon auf dem neuesten Stand.' : `${label}: keine Änderungen seit dem letzten Abgleich.`;
  const parts = [
    r.replaced > 0 && `${r.replaced} aktualisiert`,
    r.inserted > 0 && `${r.inserted} neu`,
    r.removed > 0 && `${r.removed} entfernt`,
    r.unchanged > 0 && `${r.unchanged} unverändert`,
    r.moved && 'Reihenfolge übernommen',
    (r.hidden ?? 0) > 0 && `${r.hidden} ausgeblendet`,
    (r.shown ?? 0) > 0 && `${r.shown} eingeblendet`,
  ].filter(Boolean);
  const text = `${send ? 'An TakePart geschickt' : `${label} abgeglichen`}: ${parts.join(', ') || 'keine Änderungen'}.`;
  const review = r.review?.length ?? 0;
  const overridden = r.overridden?.length ?? 0;
  return [
    text,
    r.kept > 0 &&
      `${r.kept === 1 ? `Eine in ${label} gelöschte Folie bleibt, weil sie Ergebnisse hat` : `${r.kept} in ${label} gelöschte Folien bleiben, weil sie Ergebnisse haben`} – bitte selbst prüfen.`,
    review > 0 &&
      `${review === 1 ? 'Eine Folie behält ihre' : `${review} Folien behalten ihre`} eigenen Animationen auf dem neuen Bild – bitte prüfen („Animationen nachbessern“).`,
    overridden > 0 &&
      `${overridden === 1 ? 'Bei einer Folie haben' : `Bei ${overridden} Folien haben`} die Animationen aus ${label} die eigenen ersetzt.`,
    (r.orphans ?? 0) > 0 &&
      `${r.orphans === 1 ? 'Ein TakePart-Platzhalter gehört' : `${r.orphans} TakePart-Platzhalter gehören`} zu keiner Folie hier (kopiert oder in TakePart gelöscht) und ${r.orphans === 1 ? 'wurde' : 'wurden'} übergangen – neue Live-Folien bitte über „Einfügen“ anlegen.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Abgleich ausführen (Fortschritt, Fehler); von Editor-Banner, Auto-Abgleich und Dialog genutzt */
export function useGoogleSync(
  presentationId: number,
  data: { slides: Slide[]; sources: Record<string, { key: string | null; hash: string | null }>; source: SourceInfo | null } | undefined,
  onDone: (result: SyncResult) => void,
) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * `manual`: per Klick ausgelöst – dann darf bei vielen Löschungen nachgefragt werden.
   * `force`: alles neu einlesen, auch wenn sich bei Google nichts geändert hat.
   */
  const run = async (manual = true, force = false) => {
    if (data?.source?.kind !== 'google' || progress) return;
    setError(null);
    try {
      const result = await syncFromGoogle({
        presentationId,
        slides: data.slides,
        sources: data.sources,
        baseHash: data.source.syncedHash,
        onProgress: setProgress,
        confirmRemoval: manual ? (count, total) => confirmRemoval(confirm, 'Google Slides', count, total) : undefined,
        force,
      });
      onDone(result);
    } catch (err) {
      // Jemand anderes hat gerade abgeglichen – dessen Ergebnis laden
      if (!(err instanceof ApiError && err.status === 409 && err.message.includes('schon abgeglichen'))) setError(errorMessage(err));
    } finally {
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: ['presentation', presentationId] });
      await queryClient.invalidateQueries({ queryKey: ['versions', presentationId] });
    }
  };
  return { run, progress, error, clearError: () => setError(null) };
}

/** Rückfrage, wenn ein Abgleich ungewöhnlich viele verknüpfte Folien entfernen würde */
export const confirmRemoval = (confirm: ReturnType<typeof useConfirm>, label: string, count: number, total: number) =>
  confirm({
    title: `${count} von ${total} Folien entfernen?`,
    text: `In ${label} ${count === 1 ? 'fehlt' : 'fehlen'} ${count} von ${total} Folien. Folien mit Ergebnissen bleiben hier erhalten.`,
    confirmLabel: 'Entfernen',
    danger: true,
  });

/** `send`: aus Sicht von PowerPoint (Add-in) – die Präsentation wird zu TakePart geschickt */
export function SyncProgressBar({ progress, send = false }: { progress: SyncProgress; send?: boolean }) {
  const page = `${Math.min((progress.done ?? 0) + 1, progress.total ?? 0)} von ${progress.total}`;
  const share = progress.step === 'pages' && progress.total ? (progress.done ?? 0) / progress.total : progress.step === 'saving' ? 1 : 0.05;
  return (
    <div className="stack-s" aria-live="polite">
      <span className="small muted">
        {progress.step === 'download' && 'Lade von Google Slides …'}
        {progress.step === 'read' && (send ? 'Bereite die Präsentation vor …' : 'Lese die Dateien …')}
        {progress.step === 'pages' && (send ? `Schicke Folie ${page} zu TakePart …` : `Folie ${page} …`)}
        {progress.step === 'saving' && (send ? 'Fast fertig …' : 'Speichere …')}
      </span>
      <div className="progress">
        <div style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

/**
 * Verknüpfung mit Google Slides: Freigabelink eintragen („Jeder mit dem Link“),
 * Stand ansehen, abgleichen, lösen. Neue Fassungen erkennt der Server von selbst;
 * mit „automatisch“ gleicht der Editor beim Öffnen ab.
 */
export function GoogleSourceDialog({
  presentationId,
  source: current,
  sync,
  live,
  onClose,
}: {
  presentationId: number;
  source: SourceInfo | null;
  sync: ReturnType<typeof useGoogleSync>;
  live: boolean;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  // Mit einer PowerPoint-Datei verknüpft: hier wie unverknüpft, Verknüpfen ersetzt sie
  const source = current?.kind === 'google' ? current : null;
  const [url, setUrl] = useState(source?.url ?? '');
  const [autoSync, setAutoSync] = useState(source?.autoSync ?? true);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['presentation', presentationId] });

  const link = useMutation({
    mutationFn: () => api<SourceInfo>(`/api/presentations/${presentationId}/source`, { method: 'PUT', body: { url, autoSync } }),
    onMutate: () => setError(null),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const setAuto = useMutation({
    mutationFn: (value: boolean) => api(`/api/presentations/${presentationId}/source`, { method: 'PATCH', body: { autoSync: value } }),
    onSuccess: refresh,
    onError: (err) => setError(errorMessage(err)),
  });
  const unlink = useMutation({
    mutationFn: () => api(`/api/presentations/${presentationId}/source`, { method: 'DELETE' }),
    onSuccess: async () => {
      setUrl('');
      await refresh();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const busy = !!sync.progress;
  const dialog = useDialog(busy || link.isPending || unlink.isPending ? null : onClose);
  return (
    <div
      ref={dialog}
      className="dialog-backdrop is-top"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-title"
      onClick={busy ? undefined : onClose}
    >
      <div className="dialog card card-pad stack" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 id="google-title">{source ? 'Google Slides' : 'Mit Google Slides verknüpfen'}</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Schließen" autoFocus={!!source}>
            <X />
          </button>
        </div>
        <p className="muted small">
          In Google Slides unter „Freigeben“ den allgemeinen Zugriff auf „Jeder mit dem Link“ stellen und den Link hier einfügen. TakePart
          holt Folienbilder, Sprechernotizen und Animationen und prüft regelmäßig auf Änderungen. Neue Folien erscheinen an der passenden
          Stelle, eigene Abstimmungen und Übungen dazwischen bleiben, wo sie sind. Vor jedem Abgleich entsteht eine Version.
        </p>
        {current?.kind === 'file' && (
          <p className="small">
            Diese Präsentation wird zurzeit mit der PowerPoint-Datei „{current.name}“ abgeglichen. Verknüpfen mit Google Slides ersetzt das.
          </p>
        )}
        <form
          className="stack-s"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) link.mutate();
          }}
        >
          <input
            className="input"
            type="url"
            placeholder="https://docs.google.com/presentation/d/…"
            autoFocus={!source}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label="Freigabelink"
            disabled={busy}
          />
          <label className="switch small">
            <input
              type="checkbox"
              checked={source ? source.autoSync : autoSync}
              onChange={(e) => (source ? setAuto.mutate(e.target.checked) : setAutoSync(e.target.checked))}
            />
            Beim Öffnen des Editors automatisch abgleichen (nie während einer Durchführung)
          </label>
          {(!source || url.trim() !== source.url) && (
            <div className="actions">
              <button className="btn btn-primary" disabled={!url.trim() || link.isPending || busy}>
                <BusyIcon busy={link.isPending}>
                  <Link2 />
                </BusyIcon>{' '}
                {link.isPending ? 'Prüfe Link …' : source ? 'Link ändern' : 'Verknüpfen'}
              </button>
            </div>
          )}
        </form>

        {source && (
          <div className="stack-s source-status">
            <span className="small">
              Zuletzt abgeglichen: <strong>{when(source.syncedAt)}</strong> · geprüft: {when(source.checkedAt)}
            </span>
            {source.changed && !busy && (
              <span className="small">{source.syncedHash ? 'Bei Google gibt es eine neue Fassung.' : 'Noch nicht abgeglichen.'}</span>
            )}
            {source.error && <div className="error-box">{source.error}</div>}
            {sync.progress && <SyncProgressBar progress={sync.progress} />}
            {sync.error && <div className="error-box">{sync.error}</div>}
            <div className="actions">
              <button
                className="btn btn-ghost actions-start"
                disabled={busy}
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Verknüpfung lösen?',
                    text: 'Die Folien bleiben, werden aber nicht mehr aktualisiert.',
                    confirmLabel: 'Lösen',
                  });
                  if (ok) unlink.mutate();
                }}
              >
                <Unlink /> Verknüpfung lösen
              </button>
              {/* Per Klick immer vollständig: liest auch Unverändertes neu ein (z. B. nach Verbesserungen am Import) */}
              {/* Primär nur, solange oben kein geänderter Link auf „Link ändern“ wartet */}
              <button
                className={url.trim() !== source.url ? 'btn' : 'btn btn-primary'}
                onClick={() => void sync.run(true, true)}
                disabled={busy || live}
                title="Alle Folien von Google Slides neu einlesen – Bilder, Notizen und Animationen"
              >
                <BusyIcon busy={!!sync.progress}>
                  <RefreshCw />
                </BusyIcon>{' '}
                {sync.progress ? 'Gleiche ab …' : 'Jetzt abgleichen'}
              </button>
            </div>
            {live && <span className="small faint">Während einer Durchführung wird nicht abgeglichen.</span>}
          </div>
        )}
        {error && <div className="error-box">{error}</div>}
      </div>
    </div>
  );
}
