import { TYPED_NAMES_NOTE } from '../../lib/protocolText.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Copy, ExternalLink, Link2, Link2Off } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../../lib/api.ts';
import { dateInput, defaultExpiry, endOfDay, type Collection } from '../../lib/protocolCollections.ts';
import { BusyIcon, useToast } from '../ui.tsx';
import './protocol-extra.css';
import { useConfirm } from '../../components/ConfirmDialog.tsx';

export interface ProtocolShareState {
  url: string;
  names: boolean;
  /** Folienbilder mitgeteilt */
  slides: boolean;
  /** Dateien der im Lauf freigegebenen Folien zum Herunterladen */
  files?: boolean;
  /** Läuft automatisch ab (ISO); `null` = nie */
  expiresAt: string | null;
}

/**
 * Fotoprotokoll teilen: eigener, zufälliger Link. Anders als die Folien-Freigabe
 * enthält er Kartentexte, Freitexte, Gruppen und – wenn nicht abgewählt – Namen.
 */
export function ProtocolShare({
  runId,
  protocol,
  inDialog = false,
}: {
  runId: number;
  protocol: ProtocolShareState | null;
  /** Im Dialog „Fotoprotokoll teilen“: ohne eigene Karte und Überschrift, mit Primärknopf */
  inDialog?: boolean;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [withoutNames, setWithoutNames] = useState(protocol ? !protocol.names : true);
  const [withSlides, setWithSlides] = useState(protocol?.slides ?? false);
  const [withFiles, setWithFiles] = useState(protocol?.files ?? false);
  const [expiry, setExpiry] = useState<string | null>(protocol?.expiresAt ? dateInput(new Date(protocol.expiresAt)) : null);
  const [busy, setBusy] = useState(false);
  const expired = !!protocol?.expiresAt && new Date(protocol.expiresAt).getTime() <= Date.now();
  // Unabhängig vom eigenen Link: Wer hier „zurückziehen“ will, soll wissen, dass es noch einen anderen gibt
  const collections = useQuery({ queryKey: ['protocol-collections'], queryFn: () => api<Collection[]>('/api/protocol-collections') });
  const alsoIn = (collections.data ?? []).filter(
    (c) => c.runIds.includes(runId) && (!c.expiresAt || new Date(c.expiresAt).getTime() > Date.now()),
  );
  const absolute = protocol ? `${location.origin}${protocol.url}` : '';

  const send = async (
    enabled: boolean,
    {
      names = !withoutNames,
      slides = withSlides,
      files = withFiles,
      until = expiry,
    }: Partial<{
      names: boolean;
      slides: boolean;
      files: boolean;
      until: string | null;
    }> = {},
  ) => {
    setBusy(true);
    try {
      await api(`/api/runs/${runId}/protocol-share`, {
        body: { enabled, names, slides, files, expiresAt: until ? endOfDay(until) : null },
      });
      await queryClient.invalidateQueries({ queryKey: ['run-results', runId] });
      toast(enabled ? (protocol ? 'Einstellung gespeichert' : 'Link erzeugt') : 'Link zurückgezogen, er funktioniert nicht mehr');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(absolute);
      toast('Link kopiert');
    } catch {
      toast('Kopieren nicht möglich, bitte den Link markieren', 'error');
    }
  };

  return (
    <section className={inDialog ? 'protocol-share' : 'card card-pad protocol-share no-print'}>
      {!inDialog && (
        <h2 className="row">
          <Link2 size={20} /> Fotoprotokoll teilen
        </h2>
      )}
      {protocol && (
        <div className="protocol-share-link">
          <input
            className="input input-small"
            readOnly
            value={absolute}
            aria-label="Link zum Fotoprotokoll"
            onFocus={(e) => e.target.select()}
          />
          <button className={inDialog ? 'btn btn-small btn-primary' : 'btn btn-small'} onClick={copy} autoFocus={inDialog}>
            <Copy /> Kopieren
          </button>
          <a className="btn btn-small" href={protocol.url} target="_blank" rel="noopener">
            <ExternalLink /> Ansehen
          </a>
          <button
            className="btn btn-small btn-danger"
            disabled={busy}
            onClick={async () => {
              const ok = await confirm({
                title: 'Link zurückziehen?',
                text: 'Wer ihn hat, sieht das Protokoll dann nicht mehr.',
                confirmLabel: 'Zurückziehen',
                danger: true,
              });
              if (ok) void send(false);
            }}
          >
            <Link2Off /> Zurückziehen
          </button>
        </div>
      )}
      {expired && (
        <p className="small protocol-share-expired">
          Der Link ist am {new Date(protocol!.expiresAt!).toLocaleDateString('de-DE', { dateStyle: 'long' })} abgelaufen. Mit einem neuen
          Datum (oder ohne Ablauf) funktioniert derselbe Link wieder.
        </p>
      )}
      <p className="protocol-share-warning">
        Der Link enthält alle Kartentexte, Freitexte, Fragen und Gruppen
        {withSlides ? ', dazu alle Folien' : ''}
        {withFiles ? (withSlides ? ' und die freigegebenen Dateien' : ', dazu die freigegebenen Dateien') : ''}
        {withoutNames ? '' : ' sowie die Namen aller, die einen angegeben haben (an Beiträgen, Fragen, Gruppen und Aufgaben)'}. Wer den Link
        hat, kann alles lesen. Nur an Beteiligte weitergeben.
      </p>
      <label className="row small">
        <input
          type="checkbox"
          checked={withoutNames}
          disabled={busy}
          onChange={(e) => {
            setWithoutNames(e.target.checked);
            if (protocol) void send(true, { names: !e.target.checked });
          }}
        />
        Namen weglassen (Beiträge ohne Namen, Gruppen nur mit Anzahl)
      </label>
      {withoutNames && <p className="small muted">{TYPED_NAMES_NOTE}</p>}
      <label className="row small">
        <input
          type="checkbox"
          checked={withSlides}
          disabled={busy}
          onChange={(e) => {
            setWithSlides(e.target.checked);
            if (protocol) void send(true, { slides: e.target.checked });
          }}
        />
        Folien einschließen
      </label>
      <label className="row small">
        <input
          type="checkbox"
          checked={withFiles}
          disabled={busy}
          onChange={(e) => {
            setWithFiles(e.target.checked);
            if (protocol) void send(true, { files: e.target.checked });
          }}
        />
        Freigegebene Dateien zum Herunterladen
      </label>
      <div className="protocol-share-expiry small">
        <label className="row">
          <input
            type="checkbox"
            checked={expiry !== null}
            disabled={busy}
            onChange={(e) => {
              const next = e.target.checked ? defaultExpiry() : null;
              setExpiry(next);
              if (protocol) void send(true, { until: next });
            }}
          />
          Link läuft automatisch ab{expiry !== null && ' am'}
        </label>
        {expiry !== null && (
          <input
            className="input input-small"
            type="date"
            value={expiry}
            min={dateInput(new Date())}
            disabled={busy}
            aria-label="Ablaufdatum"
            onChange={(e) => {
              const next = e.target.value;
              if (!next) return;
              setExpiry(next);
              if (protocol && next >= dateInput(new Date())) void send(true, { until: next });
            }}
          />
        )}
        {expiry !== null && <span className="faint">(bis 23:59 Uhr, danach funktioniert der Link nicht mehr)</span>}
      </div>
      {!protocol && (
        <div className={inDialog ? 'actions' : 'row'}>
          <button className={inDialog ? 'btn btn-primary' : 'btn'} disabled={busy} onClick={() => void send(true)}>
            <BusyIcon busy={busy}>
              <Link2 />
            </BusyIcon>{' '}
            {busy ? 'Erzeuge …' : 'Link erzeugen'}
          </button>
        </div>
      )}
      <p className="small muted no-print">
        Mehrere Durchführungen in einem Link teilen: <Link to={`/admin/protokolle?neu=${runId}`}>Sammel-Link anlegen</Link>
      </p>
      {alsoIn.length > 0 && (
        <p className="small muted no-print">
          Schon geteilt über {alsoIn.length === 1 ? 'den Sammel-Link' : 'die Sammel-Links'} {alsoIn.map((c) => `„${c.title}“`).join(', ')}:{' '}
          <Link to="/admin/protokolle">Verwalten</Link>
        </p>
      )}
    </section>
  );
}

/** Neue Präsentation als Vorlage für den Folgetermin anlegen und im Editor öffnen (für Knopf und Menü) */
export function useFollowup(runId: number) {
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { id } = await api<{ id: number }>(`/api/runs/${runId}/followup`, {
        body: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      });
      toast('Folgetermin angelegt');
      navigate(`/admin/p/${id}`);
    } catch (err) {
      toast(errorMessage(err), 'error');
      setBusy(false);
    }
  };
  return { busy, create };
}

export function FollowupButton({ runId, className = 'btn' }: { runId: number; className?: string }) {
  const { busy, create } = useFollowup(runId);
  return (
    <button
      className={className}
      onClick={() => void create()}
      disabled={busy}
      title="Neue Präsentation mit Rückblick und den vereinbarten Themen"
    >
      <BusyIcon busy={busy}>
        <CalendarPlus />
      </BusyIcon>{' '}
      {busy ? 'Lege an …' : 'Folgetermin anlegen'}
    </button>
  );
}
