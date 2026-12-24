import { useQueryClient } from '@tanstack/react-query';
import { BusyIcon } from '../ui.tsx';
import { FileText, Plug, Presentation as PptIcon, RefreshCw, Unlink, X } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { syncWithPowerPoint, type SyncProgress, type SyncResult } from '../../lib/sourceSync.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { useConfirm } from '../ConfirmDialog.tsx';
import { confirmRemoval, SyncProgressBar, type SourceInfo } from './GoogleSource.tsx';
import { isPdf, isPptx } from './ImportDialog.tsx';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie';

/**
 * Abgleich mit PowerPoint: PPTX und das daraus exportierte PDF auswählen (oder
 * hineinziehen). Wie bei Google Slides werden Folien über ihre Kennung zugeordnet –
 * neue eingefügt, gelöschte (ohne Ergebnisse) entfernt, unveränderte übersprungen.
 * Beim ersten Mal wird mit der Datei verknüpft (`PUT …/source/file`).
 */
export function PowerPointSourceDialog({
  presentationId,
  source,
  live,
  onClose,
  onDone,
  onConnectAddin,
}: {
  presentationId: number;
  source: SourceInfo | null;
  live: boolean;
  onClose: () => void;
  onDone: (result: SyncResult) => void;
  /** Assistent „PowerPoint-Add-in verbinden“ (Add-in) öffnen */
  onConnectAddin: () => void;
}) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [pdf, setPdf] = useState<File | null>(null);
  const [pptx, setPptx] = useState<File | null>(null);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const busy = !!progress;
  const linked = source?.kind === 'file' ? source : null;
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['presentation', presentationId] });
    await queryClient.invalidateQueries({ queryKey: ['versions', presentationId] });
  };
  const dialog = useDialog(busy ? null : onClose);

  const takeFiles = (files: File[]) => {
    const p = files.find(isPdf);
    const x = files.find(isPptx);
    if (p) setPdf(p);
    if (x) setPptx(x);
    if (!p && !x && files.length > 0) setError('Bitte eine PowerPoint-Datei (.pptx) und ein PDF wählen.');
  };

  const start = async () => {
    if (!pdf || !pptx || busy) return;
    setError(null);
    if (source?.kind === 'google') {
      const ok = await confirm({
        title: 'Google Slides durch PowerPoint ersetzen?',
        text: 'Die Präsentation ist mit Google Slides verknüpft. Danach wird nur noch mit der PowerPoint-Datei abgeglichen.',
        confirmLabel: 'Ersetzen',
      });
      if (!ok) return;
    }
    setProgress({ step: 'read' });
    try {
      const result = await syncWithPowerPoint(presentationId, pdf, pptx, {
        onProgress: setProgress,
        confirmRemoval: (count, total) => confirmRemoval(confirm, 'der PowerPoint-Datei', count, total),
      });
      onDone(result);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409 && err.message.includes('schon abgeglichen')
          ? 'Jemand anderes hat gerade abgeglichen – bitte das Ergebnis prüfen und bei Bedarf erneut abgleichen.'
          : errorMessage(err),
      );
    } finally {
      setProgress(null);
      await refresh();
    }
  };

  const unlink = async () => {
    const ok = await confirm({
      title: 'Verknüpfung lösen?',
      text: 'Die Folien bleiben. Ein späterer Abgleich ordnet wieder der Reihe nach bzw. über die Überschriften zu.',
      confirmLabel: 'Lösen',
    });
    if (!ok) return;
    try {
      await api(`/api/presentations/${presentationId}/source`, { method: 'DELETE' });
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!busy) takeFiles(Array.from(e.dataTransfer.files));
  };

  return (
    <div
      ref={dialog}
      className="dialog-backdrop is-top"
      role="dialog"
      aria-modal="true"
      aria-labelledby="powerpoint-title"
      onClick={busy ? undefined : onClose}
    >
      <div
        className={`dialog card card-pad stack ${over ? 'is-file-over' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <div className="row-between">
          <h2 id="powerpoint-title">{linked ? 'PowerPoint-Datei abgleichen' : 'PowerPoint importieren'}</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Schließen" autoFocus>
            <X />
          </button>
        </div>
        <p className="muted small">
          Direkt aus PowerPoint über das Add-in – oder die PowerPoint-Datei und ein daraus exportiertes PDF wählen bzw. hierher ziehen.
          Folien, Notizen und Animationen werden übernommen, eigene Abstimmungen bleiben an ihrem Platz.
        </p>

        <button type="button" className="file-drop file-drop-action" onClick={onConnectAddin} disabled={busy}>
          <Plug />
          <span className="grow">
            <strong>Add-in verbinden</strong>
            <span className="small faint" style={{ display: 'block' }}>
              Direkt aus PowerPoint schicken – ohne PDF-Export
            </span>
          </span>
        </button>

        {linked && (
          <span className="small source-status">
            Verknüpft mit <strong>{linked.name}</strong> · zuletzt abgeglichen: {when(linked.syncedAt)}
          </span>
        )}

        <label className={`file-drop ${pptx ? 'has-file' : ''}`}>
          <PptIcon />
          <span className="grow">
            <strong>{pptx ? pptx.name : 'PowerPoint-Datei (.pptx) auswählen'}</strong>
            <span className="small faint" style={{ display: 'block' }}>
              Für Notizen, Animationen und die Zuordnung der Folien
            </span>
          </span>
          <input
            type="file"
            accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            className="visually-hidden"
            disabled={busy}
            onChange={(e) => setPptx(e.target.files?.[0] ?? null)}
          />
        </label>
        <label className={`file-drop ${pdf ? 'has-file' : ''}`}>
          <FileText />
          <span className="grow">
            <strong>{pdf ? pdf.name : 'PDF auswählen'}</strong>
            <span className="small faint" style={{ display: 'block' }}>
              {pdf ? `${(pdf.size / 1024 / 1024).toFixed(1)} MB` : 'Aus genau dieser PowerPoint-Datei exportiert'}
            </span>
          </span>
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="visually-hidden"
            disabled={busy}
            onChange={(e) => setPdf(e.target.files?.[0] ?? null)}
          />
        </label>

        {progress && <SyncProgressBar progress={progress} />}
        {error && <div className="error-box">{error}</div>}
        {live && <span className="small faint">Während einer Durchführung wird nicht abgeglichen.</span>}

        <div className="actions">
          {linked && (
            <button className="btn btn-ghost actions-start" onClick={() => void unlink()} disabled={busy}>
              <Unlink /> Verknüpfung lösen
            </button>
          )}
          <button className="btn btn-primary" onClick={() => void start()} disabled={!pdf || !pptx || busy || live}>
            <BusyIcon busy={busy}>
              <RefreshCw />
            </BusyIcon>{' '}
            {linked ? (busy ? 'Gleiche ab …' : 'Abgleichen') : busy ? 'Importiere …' : 'Importieren'}
          </button>
        </div>
      </div>
    </div>
  );
}
