import { TYPED_NAMES_NOTE } from '../../lib/protocolText.ts';
import { useMutation } from '@tanstack/react-query';
import { Copy, ExternalLink, Link2, Search, X } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import {
  dateInput,
  defaultExpiry,
  endOfDay,
  type Collection,
  type CollectionDraft,
  type PickableRun,
} from '../../lib/protocolCollections.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { attendees } from '../../lib/plural.ts';
import { BusyIcon, useToast } from '../ui.tsx';
import '../protocol/protocol-extra.css';

/** Datum mit Uhrzeit – mehrere Durchführungen am selben Tag bleiben unterscheidbar */
const runDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
};

/** Umlaute und Groß/klein egal */
const fold = (s: string) => s.toLocaleLowerCase('de').normalize('NFD').replace(/\p{M}/gu, '');

/** Durchführungen auswählen (nach Präsentation gruppiert, durchsuchbar) und Optionen setzen */
export function CollectionDialog({
  id,
  initial,
  runs,
  onClose,
  onSaved,
}: {
  id: number | null;
  initial: CollectionDraft;
  runs: PickableRun[];
  onClose: () => void;
  onSaved: (saved: Collection, created: boolean) => void | Promise<void>;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState(initial);
  const [search, setSearch] = useState('');
  const selected = new Set(draft.runIds);
  const set = (patch: Partial<CollectionDraft>) => setDraft((d) => ({ ...d, ...patch }));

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
    // Die schon beim Öffnen gewählten zuerst – sonst müsste man sie in einer langen Liste suchen
    const chosen = new Set(initial.runIds);
    const first = (g: { runs: PickableRun[] }) => Number(g.runs.some((r) => chosen.has(r.id)));
    return [...map.entries()].sort(([, a], [, b]) => first(b) - first(a));
  }, [runs, search, initial.runIds]);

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

  // Während des Speicherns nicht mit Escape: Danach folgt noch der Dialog mit dem Link
  const dialog = useDialog(save.isPending ? null : onClose);

  const valid = draft.title.trim().length > 0 && draft.runIds.length > 0 && (!draft.expiry || draft.expiry >= dateInput(new Date()));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid && !save.isPending) save.mutate();
  };

  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="collection-title" onClick={onClose}>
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
                          <span className="faint tabular">{attendees(r.participants)}</span>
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
            {draft.slides ? ', dazu alle Folien' : ''}
            {draft.files ? (draft.slides ? ' und die freigegebenen Dateien' : ', dazu die freigegebenen Dateien') : ''}
            {draft.withoutNames ? '' : ' sowie die Namen aller, die einen angegeben haben – an Beiträgen, Fragen, Gruppen und Aufgaben'}.
            Wer den Link hat, kann alles lesen – nur an Beteiligte weitergeben.
          </p>
          <label className="row small">
            <input type="checkbox" checked={draft.withoutNames} onChange={(e) => set({ withoutNames: e.target.checked })} />
            <span className="grow">Namen weglassen (Beiträge ohne Namen, Gruppen nur mit Anzahl)</span>
          </label>
          {draft.withoutNames && <p className="small muted">{TYPED_NAMES_NOTE}</p>}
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
                onChange={(e) => set({ expiry: e.target.checked ? defaultExpiry() : null })}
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

/** Fertiger Link zum Kopieren – nach „Teilen“ in der Präsentationsliste */
export function CollectionLinkDialog({ collection, onClose }: { collection: Collection; onClose: () => void }) {
  const toast = useToast();
  const dialog = useDialog(onClose);
  const url = `${location.origin}${collection.url}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link kopiert');
      onClose();
    } catch {
      toast('Kopieren nicht möglich – bitte den Link markieren', 'error');
    }
  };
  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="collection-link-title" onClick={onClose}>
      <div className="dialog card card-pad stack" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 id="collection-link-title">Link zum Fotoprotokoll</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            <X />
          </button>
        </div>
        <input className="input" readOnly value={url} aria-label={`Link zu „${collection.title}“`} onFocus={(e) => e.target.select()} />
        <p className="small muted">Ändern oder zurückziehen kannst du ihn oben in der Leiste unter „Fotoprotokolle teilen“.</p>
        <div className="actions">
          <a className="btn" href={collection.url} target="_blank" rel="noopener">
            <ExternalLink /> Ansehen
          </a>
          <button className="btn btn-primary" onClick={() => void copy()} autoFocus>
            <Copy /> Kopieren
          </button>
        </div>
      </div>
    </div>
  );
}
