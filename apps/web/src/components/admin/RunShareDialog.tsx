import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { attendees } from '../../lib/plural.ts';
import { runDate, type PickableRun } from '../../lib/protocolCollections.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { ProtocolShare, type ProtocolShareState } from '../protocol/ProtocolShare.tsx';
import { Spinner } from '../ui.tsx';

/**
 * Fotoprotokoll einer Durchführung teilen, ohne erst die Ergebnisse zu öffnen (Präsentationsliste und
 * „Durchführungen“ im Editor). Derselbe Link und dieselben Optionen wie im Archiv. Ohne `runId` ist die
 * letzte beendete Durchführung gewählt.
 */
export function RunShareDialog({ presentationId, runId, onClose }: { presentationId: number; runId?: number; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const [picked, setPicked] = useState(runId);
  const all = useQuery({ queryKey: ['protocol-runs'], queryFn: () => api<PickableRun[]>('/api/protocol-runs') });
  const runs = all.data?.filter((r) => r.presentationId === presentationId) ?? [];
  const run = runs.find((r) => r.id === picked) ?? runs[0];
  const results = useQuery({
    queryKey: ['run-results', run?.id],
    queryFn: () => api<{ protocol: ProtocolShareState | null }>(`/api/runs/${run!.id}/results`),
    enabled: !!run,
  });
  const error = all.error ?? results.error;
  const protocol = results.data?.protocol ?? null;

  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="run-share-title" onClick={onClose}>
      <div className="dialog card card-pad stack" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 id="run-share-title">Fotoprotokoll teilen</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            <X />
          </button>
        </div>
        {run && runs.length > 1 ? (
          <label className="field">
            <span>Durchführung</span>
            <select className="select" value={run.id} onChange={(e) => setPicked(Number(e.target.value))}>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {runDate(r.startedAt)} ({attendees(r.participants)})
                </option>
              ))}
            </select>
          </label>
        ) : (
          run && (
            <p className="small muted">
              Durchführung vom {runDate(run.startedAt)} ({attendees(run.participants)})
            </p>
          )
        )}
        {error ? (
          <div className="error-box">{errorMessage(error)}</div>
        ) : all.data && !run ? (
          <p className="muted">Noch keine beendete Durchführung. Erst danach gibt es ein Fotoprotokoll.</p>
        ) : !run || !results.data ? (
          <Spinner />
        ) : (
          <ProtocolShare
            key={`${run.id}-${protocol?.url ?? 'none'}-${protocol?.expiresAt ?? ''}`}
            runId={run.id}
            protocol={protocol}
            inDialog
          />
        )}
      </div>
    </div>
  );
}
