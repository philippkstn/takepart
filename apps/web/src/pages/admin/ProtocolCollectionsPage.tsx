import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Link2, Link2Off, Pencil, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { useConfirm } from '../../components/ConfirmDialog.tsx';
import { BusyIcon, FullScreenSpinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { useEscape } from '../../lib/useEscape.ts';
import '../../components/protocol/protocol-extra.css';

/** Beendete Durchführung zur Auswahl (`GET /api/protocol-runs`) */
interface PickableRun {
  id: number;
  presentationId: number;
  title: string;
  startedAt: string;
  endedAt: string;
  participants: number;
}

/** Sammel-Link (`GET /api/protocol-collections`) */
interface Collection {
  id: number;
  title: string;
  url: string;
  names: boolean;
  slides: boolean;
  files: boolean;
  expiresAt: string | null;
  runIds: number[];
}

interface Draft {
  title: string;
  runIds: number[];
  withoutNames: boolean;
  slides: boolean;
  files: boolean;
  /** `YYYY-MM-DD` (Ortszeit) oder `null` = läuft nicht ab */
  expiry: string | null;
}

const DEFAULT_EXPIRY_DAYS = 30;

function dateInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const endOfDay = (date: string) => new Date(`${date}T23:59:59.999`).toISOString();

/** Datum mit Uhrzeit – mehrere Durchführungen am selben Tag bleiben unterscheidbar */
const runDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
};

/** Umlaute und Groß/klein egal */
const fold = (s: string) =>
  s
    .toLocaleLowerCase('de')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');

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
  const [editing, setEditing] = useState<{ id: number | null; draft: Draft } | null>(null);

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
      toast('Link zurückgezogen – er funktioniert nicht mehr');
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(`${location.origin}${url}`);
      toast('Link kopiert');
    } catch {
      toast('Kopieren nicht möglich – bitte den Link markieren', 'error');
    }
  };

  if (collections.isLoading || runs.isLoading) return <FullScreenSpinner />;
  const byId = new Map((runs.data ?? []).map((r) => [r.id, r]));

  return (
    <main className="page stack">
      <div className="row-between">
        <div className="stack-s">
          <h1>Fotoprotokolle teilen</h1>
          <p className="muted">Ein Link für mehrere Durchführungen – die Startseite zeigt sie zur Auswahl.</p>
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
                    onClick={() =>
                      setEditing({
                        id: c.id,
                        draft: {
                          title: c.title,
                          runIds: c.runIds.filter((id) => byId.has(id)),
                          withoutNames: !c.names,
                          slides: c.slides,
                          files: c.files,
                          expiry: c.expiresAt ? dateInput(new Date(c.expiresAt)) : null,
                        },
                      })
                    }
                  >
                    <Pencil />
                  </button>
                </div>
                <div className="protocol-share-link">
                  <input
                    className="input"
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
            toast(created ? `Link „${saved.title}“ erzeugt – zum Teilen kopieren` : 'Gespeichert');
          }}
        />
      )}
    </main>
  );
}

function newDraft(runIds: number[], title: string): Draft {
  return {
    title,
    runIds,
    withoutNames: false,
    slides: false,
    files: false,
    expiry: dateInput(new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 86_400_000)),
  };
}

/** Durchführungen auswählen (nach Präsentation gruppiert, durchsuchbar) und Optionen setzen */
function CollectionDialog({
  id,
  initial,
  runs,
  onClose,
  onSaved,
}: {
  id: number | null;
  initial: Draft;
  runs: PickableRun[];
  onClose: () => void;
  onSaved: (saved: Collection, created: boolean) => void | Promise<void>;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState(initial);
  const [search, setSearch] = useState('');
  useEscape(onClose);
  const selected = new Set(draft.runIds);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  /** Präsentationen mit ihren Durchführungen (neueste zuerst); Suche über den Titel */
  const groups = useMemo(() => {
    const q = fold(search.trim());
    const map = new Map<number, { title: string; runs: PickableRun[] }>();
    for (const r of runs) {
      if (q && !fold(r.title).includes(q)) continue;
      const g = map.get(r.presentationId) ?? { title: r.title, runs: [] };
      g.runs.push(r);
      map.set(r.presentationId, g);
    }
    return [...map.entries()];
  }, [runs, search]);

  const toggle = (ids: number[], on: boolean) =>
    setDraft((d) => {
      const next = new Set(d.runIds);
      for (const runId of ids) {
        if (on) next.add(runId);
        else next.delete(runId);
      }
      // Reihenfolge der Auswahl wie in der Liste (neueste zuerst)
      return { ...d, runIds: runs.filter((r) => next.has(r.id)).map((r) => r.id) };
    });

  const save = useMutation({
    mutationFn: () =>
      api<Collection>(id === null ? '/api/protocol-collections' : `/api/protocol-collections/${id}`, {
        method: id === null ? 'POST' : 'PUT',
        body: {
          title: draft.title,
          runIds: draft.runIds,
          names: !draft.withoutNames,
          slides: draft.slides,
          files: draft.files,
          expiresAt: draft.expiry ? endOfDay(draft.expiry) : null,
        },
      }),
    onSuccess: (saved) => onSaved(saved, id === null),
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const valid = draft.title.trim().length > 0 && draft.runIds.length > 0 && (!draft.expiry || draft.expiry >= dateInput(new Date()));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid && !save.isPending) save.mutate();
  };

  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="collection-title" onClick={onClose}>
      <form className="dialog dialog-wide card card-pad stack collection-dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row-between">
          <h2 id="collection-title">{id === null ? 'Neuer Sammel-Link' : 'Sammel-Link bearbeiten'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            <X />
          </button>
        </div>

        <label className="field">
          <span>Titel auf der Startseite</span>
          <input
            className="input"
            value={draft.title}
            maxLength={200}
            placeholder="z. B. Führungskräfte-Workshops Herbst"
            onChange={(e) => set({ title: e.target.value })}
            autoFocus
          />
        </label>

        <div className="stack-s">
          <div className="row-between">
            <span className="label">Durchführungen</span>
            <span className="small muted">{draft.runIds.length} ausgewählt</span>
          </div>
          {runs.length === 0 ? (
            <p className="small muted">Noch keine beendeten Durchführungen.</p>
          ) : (
            <>
              <label className="collection-search">
                <Search aria-hidden size={16} />
                <input
                  className="input"
                  type="search"
                  value={search}
                  placeholder="Präsentation suchen"
                  aria-label="Präsentation suchen"
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="collection-picker">
                {groups.length === 0 && <p className="small muted">Keine Präsentation gefunden.</p>}
                {groups.map(([presentationId, g]) => {
                  const ids = g.runs.map((r) => r.id);
                  const count = ids.filter((runId) => selected.has(runId)).length;
                  return (
                    <fieldset key={presentationId} className="collection-group">
                      <legend>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={count === ids.length}
                            ref={(el) => {
                              if (el) el.indeterminate = count > 0 && count < ids.length;
                            }}
                            onChange={(e) => toggle(ids, e.target.checked)}
                          />
                          <strong>{g.title}</strong>
                        </label>
                      </legend>
                      {g.runs.map((r) => (
                        <label key={r.id} className="row small collection-run">
                          <input type="checkbox" checked={selected.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} />
                          <span className="grow">{runDate(r.startedAt)}</span>
                          <span className="faint tabular">{r.participants} Teilnehmende</span>
                        </label>
                      ))}
                    </fieldset>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="stack-s">
          <p className="protocol-share-warning small">
            Der Link enthält alle Kartentexte, Freitexte, Fragen und Gruppen der gewählten Durchführungen
            {draft.withoutNames ? '' : ' sowie die Namen in Gruppeneinteilung und Q&A'}
            {draft.slides ? ', dazu alle Folien' : ''}
            {draft.files ? ' und die freigegebenen Dateien' : ''}. Wer den Link hat, kann alles lesen – nur an Beteiligte weitergeben.
          </p>
          <label className="row small">
            <input type="checkbox" checked={draft.withoutNames} onChange={(e) => set({ withoutNames: e.target.checked })} />
            Namen weglassen
          </label>
          <label className="row small">
            <input type="checkbox" checked={draft.slides} onChange={(e) => set({ slides: e.target.checked })} />
            Folien einschließen
          </label>
          <label className="row small">
            <input type="checkbox" checked={draft.files} onChange={(e) => set({ files: e.target.checked })} />
            Dateien zum Herunterladen
          </label>
          <div className="protocol-share-expiry small">
            <label className="row">
              <input
                type="checkbox"
                checked={draft.expiry !== null}
                onChange={(e) =>
                  set({ expiry: e.target.checked ? dateInput(new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 86_400_000)) : null })
                }
              />
              Link läuft automatisch ab am
            </label>
            {draft.expiry !== null && (
              <input
                className="input"
                type="date"
                value={draft.expiry}
                min={dateInput(new Date())}
                aria-label="Ablaufdatum"
                onChange={(e) => e.target.value && set({ expiry: e.target.value })}
              />
            )}
          </div>
        </div>

        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn btn-primary" disabled={!valid || save.isPending}>
            <BusyIcon busy={save.isPending}>
              <Link2 />
            </BusyIcon>{' '}
            {save.isPending ? 'Speichere …' : id === null ? 'Link erzeugen' : 'Speichern'}
          </button>
        </div>
      </form>
    </div>
  );
}
