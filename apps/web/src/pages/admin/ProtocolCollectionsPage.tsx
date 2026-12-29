import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Link2, Link2Off, Pencil } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useConfirm } from '../../components/ConfirmDialog.tsx';
import { CollectionDialog } from '../../components/admin/CollectionDialog.tsx';
import { BusyIcon, FullScreenSpinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { editDraft, newDraft, type Collection, type EditedCollection, type PickableRun } from '../../lib/protocolCollections.ts';

/**
 * Sammel-Links fürs Fotoprotokoll: ein Link für mehrere Durchführungen (auch aus verschiedenen
 * Präsentationen), dessen Startseite die Durchführungen zur Auswahl zeigt. Getrennt vom Link
 * einer einzelnen Durchführung (Archiv) – eigene Optionen, eigenes Zurückziehen.
 */
export default function ProtocolCollectionsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const collections = useQuery({ queryKey: ['protocol-collections'], queryFn: () => api<Collection[]>('/api/protocol-collections') });
  const runs = useQuery({ queryKey: ['protocol-runs'], queryFn: () => api<PickableRun[]>('/api/protocol-runs') });
  const [editing, setEditing] = useState<EditedCollection | null>(null);

  const byId = useMemo(() => new Map((runs.data ?? []).map((r) => [r.id, r])), [runs.data]);
  // Aus dem Archiv: `?neu=<Durchführung>` öffnet den Dialog mit dieser Durchführung
  const preselect = Number(params.get('neu'));
  useEffect(() => {
    if (!preselect || !runs.data) return;
    const run = runs.data.find((r) => r.id === preselect);
    setEditing({ id: null, draft: newDraft(run ? [run.id] : [], run?.title ?? '') });
    setParams({}, { replace: true });
  }, [preselect, runs.data, setParams]);

  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/protocol-collections/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['protocol-collections'] });
      toast('Link zurückgezogen, er funktioniert nicht mehr');
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(`${location.origin}${url}`);
      toast('Link kopiert');
    } catch {
      toast('Kopieren nicht möglich, bitte den Link markieren', 'error');
    }
  };

  if (collections.isLoading || runs.isLoading) return <FullScreenSpinner />;

  return (
    <main className="page stack">
      <div className="row-between">
        <div className="stack-s">
          <h1>Fotoprotokolle teilen</h1>
          <p className="muted">Ein Link für mehrere Durchführungen. Die Startseite zeigt sie zur Auswahl.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setEditing({ id: null, draft: newDraft([], '') })}>
          <Link2 /> Neuer Sammel-Link
        </button>
      </div>

      {!collections.data?.length ? (
        <p className="card card-pad muted">
          Noch kein Sammel-Link. Wähle beendete Durchführungen aus deinen Präsentationen und teile ihre Fotoprotokolle mit einem Link.
        </p>
      ) : (
        <ul className="collection-list">
          {collections.data.map((c) => {
            const expired = !!c.expiresAt && new Date(c.expiresAt).getTime() <= Date.now();
            const known = c.runIds.filter((id) => byId.has(id)).length;
            return (
              <li key={c.id} className="card card-pad stack-s collection-admin">
                <div className="row-between">
                  <div className="stack-s">
                    <strong>{c.title}</strong>
                    <span className="small muted">
                      {known === 1 ? '1 Durchführung' : `${known} Durchführungen`}
                      {c.names ? '' : ' · ohne Namen'}
                      {c.slides ? ' · mit Folien' : ''}
                      {c.files ? ' · mit Dateien' : ''}
                      {c.expiresAt
                        ? expired
                          ? ` · abgelaufen am ${new Date(c.expiresAt).toLocaleDateString('de-DE')}`
                          : ` · bis ${new Date(c.expiresAt).toLocaleDateString('de-DE')}`
                        : ''}
                    </span>
                  </div>
                  <button
                    className="icon-btn"
                    aria-label={`„${c.title}“ bearbeiten`}
                    title="Bearbeiten"
                    onClick={() => setEditing(editDraft(c, runs.data ?? []))}
                  >
                    <Pencil />
                  </button>
                </div>
                <div className="protocol-share-link">
                  <input
                    className="input input-small"
                    readOnly
                    value={`${location.origin}${c.url}`}
                    aria-label={`Link zu „${c.title}“`}
                    onFocus={(e) => e.target.select()}
                  />
                  <button className="btn btn-small" onClick={() => void copy(c.url)}>
                    <Copy /> Kopieren
                  </button>
                  <a className="btn btn-small" href={c.url} target="_blank" rel="noopener">
                    <ExternalLink /> Ansehen
                  </a>
                  <button
                    className="btn btn-small btn-danger"
                    disabled={remove.isPending && remove.variables === c.id}
                    onClick={async () => {
                      const ok = await confirm({
                        title: 'Link zurückziehen?',
                        text: 'Wer ihn hat, sieht die Protokolle dann nicht mehr. Die Links einzelner Durchführungen bleiben, wie sie sind.',
                        confirmLabel: 'Zurückziehen',
                        danger: true,
                      });
                      if (ok) remove.mutate(c.id);
                    }}
                  >
                    <BusyIcon busy={remove.isPending && remove.variables === c.id}>
                      <Link2Off />
                    </BusyIcon>{' '}
                    {remove.isPending && remove.variables === c.id ? 'Ziehe zurück …' : 'Zurückziehen'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <CollectionDialog
          id={editing.id}
          initial={editing.draft}
          runs={runs.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={async (saved, created) => {
            setEditing(null);
            await queryClient.invalidateQueries({ queryKey: ['protocol-collections'] });
            toast(created ? `Link „${saved.title}“ erzeugt, zum Teilen kopieren` : 'Gespeichert');
          }}
        />
      )}
    </main>
  );
}
