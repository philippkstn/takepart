import { formatBytes, type BrandView } from '@slides/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, Download, ExternalLink, FileText, Users } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import { LegalLinks } from '../components/LegalLinks.tsx';
import { PdfButton, PrintButton, ProtocolView, type ProtocolData } from '../components/protocol/ProtocolView.tsx';
import { durationLabel } from '../components/protocol/RunTimes.tsx';
import { BrandMark, FullScreenSpinner } from '../components/ui.tsx';
import { brandStyle } from '../lib/brand.ts';
import { api } from '../lib/api.ts';
import '../components/protocol/protocol-extra.css';

/** Dateien und Links der im Lauf freigegebenen Folien (nur mit „Dateien einschließen“) */
export interface SharedDownloads {
  title: string;
  files: { n: number; name: string; size: number; open: boolean }[];
  links: { label: string; url: string }[];
}

/** Adresse einer Datei: über Token und Nummer – die Kennung der Datei verlässt den Server nicht */
const sharedFileUrl = (base: string, f: SharedDownloads['files'][number]) =>
  `${base}/files/${f.n}/${encodeURIComponent(f.name)}${f.open ? '?open=1' : ''}`;

/** Nur am Bildschirm (nicht im Druck/PDF – dort wären die Links tot) */
function ProtocolDownloads({ base, items }: { base: string; items: SharedDownloads[] }) {
  return (
    <div className="card card-pad protocol-downloads no-print" role="region" aria-labelledby="protocol-downloads-title">
      <h2 id="protocol-downloads-title">Dateien</h2>
      {items.map((d, i) => (
        <div key={i} className="stack" style={{ gap: 6 }}>
          {items.length > 1 && d.title && <span className="small muted">{d.title}</span>}
          <ul className="downloads-list">
            {d.files.map((f) => (
              <li key={f.n}>
                <a
                  className="downloads-item"
                  href={sharedFileUrl(base, f)}
                  {...(f.open ? { target: '_blank', rel: 'noopener noreferrer' } : { download: f.name })}
                >
                  <FileText aria-hidden />
                  <span className="grow downloads-name">{f.name}</span>
                  <span className="small faint tabular">{formatBytes(f.size)}</span>
                  {f.open ? (
                    <ExternalLink aria-hidden className="downloads-action" />
                  ) : (
                    <Download aria-hidden className="downloads-action" />
                  )}
                </a>
              </li>
            ))}
            {d.links.map((l, j) => (
              <li key={`${l.url}-${j}`}>
                <a className="downloads-item" href={l.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink aria-hidden />
                  <span className="grow downloads-name">{l.label}</span>
                  <span className="small faint">Link</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

type SharedProtocol = ProtocolData & { downloads?: SharedDownloads[]; collection?: string };

/** Startseite eines Sammel-Links: nur Nummer, Titel, Zeitraum, Teilnehmende je Durchführung */
interface SharedCollection {
  kind: 'collection';
  title: string;
  /** Gemeinsames Branding aller Durchführungen, sonst `null` */
  brand: BrandView | null;
  runs: { n: number; title: string; startedAt: string; endedAt: string; participants: number }[];
}

function Unavailable() {
  return (
    <div className="center-screen">
      <div className="card card-pad stack" style={{ maxWidth: 420, textAlign: 'center' }}>
        <h1>Nicht verfügbar</h1>
        <p className="muted">Dieses Fotoprotokoll wurde nicht (mehr) geteilt.</p>
      </div>
    </div>
  );
}

/** Startseite: alle Durchführungen des Sammel-Links zur Auswahl */
function CollectionIndex({ token, data }: { token: string; data: SharedCollection }) {
  useEffect(() => {
    document.title = `Fotoprotokolle: ${data.title}`;
  }, [data.title]);
  return (
    <>
      <main className="collection-page" style={brandStyle(data.brand)}>
        <header className="stack-s">
          <div className="collection-logo">
            {data.brand?.logoUrl ? <img src={data.brand.logoUrl} alt={data.brand.name} /> : <BrandMark size={32} />}
          </div>
          <span className="small muted">Fotoprotokolle</span>
          <h1>{data.title}</h1>
          <p className="muted">
            {data.runs.length === 1 ? 'Eine Durchführung' : `${data.runs.length} Durchführungen`}: Wähle die, die du ansehen möchtest.
          </p>
        </header>
        {data.runs.length === 0 ? (
          <p className="card card-pad muted">Hier ist gerade kein Protokoll verfügbar.</p>
        ) : (
          <ul className="collection-list">
            {data.runs.map((r) => {
              const started = new Date(r.startedAt);
              return (
                <li key={r.n}>
                  <Link className="collection-item card" to={`/p/${encodeURIComponent(token)}/${r.n}`}>
                    <span className="grow stack-s">
                      <strong>{r.title}</strong>
                      <span className="small muted">
                        {started.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })},{' '}
                        {started.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr ·{' '}
                        {durationLabel(r.startedAt, r.endedAt)}
                      </span>
                    </span>
                    <span className="small muted row collection-count" title="Teilnehmende">
                      <Users aria-hidden size={16} /> {r.participants}
                    </span>
                    <ChevronRight aria-hidden className="collection-chevron" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </main>
      <footer className="protocol-footer">
        <LegalLinks />
      </footer>
    </>
  );
}

/** Ein Protokoll – allein geteilt oder als Nummer `n` eines Sammel-Links */
function SharedProtocolView({
  token,
  data,
  base,
  inCollection,
}: {
  token: string;
  data: SharedProtocol;
  base: string;
  inCollection: boolean;
}) {
  return (
    <>
      <ProtocolView
        run={data}
        showSlides={!!data.withSlides}
        toolbar={
          <>
            <div className="protocol-toolbar no-print">
              {inCollection && (
                <Link className="btn btn-ghost" to={`/p/${encodeURIComponent(token)}`}>
                  <ArrowLeft /> {data.collection ? `Alle Protokolle: ${data.collection}` : 'Alle Protokolle'}
                </Link>
              )}
              <span className="grow" />
              <PrintButton />
              <PdfButton run={data} />
            </div>
            {!!data.downloads?.length && <ProtocolDownloads base={base} items={data.downloads} />}
          </>
        }
      />
      <footer className="protocol-footer no-print">
        <LegalLinks />
      </footer>
    </>
  );
}

/**
 * Geteiltes Fotoprotokoll (`/p/:token`) – ohne Admin-Navigation, druckbar.
 * Enthält Kartentexte und Freitexte; Namen nur, wenn die Moderation sie nicht weggelassen hat,
 * Folien und freigegebene Dateien nur, wenn sie mitgeteilt wurden. Ist der Token ein Sammel-Link,
 * zeigt `/p/:token` die Durchführungen zur Auswahl und `/p/:token/:n` das jeweilige Protokoll.
 */
export default function ProtocolSharePage() {
  const { token = '', n } = useParams();
  const root = `/api/protocol/${encodeURIComponent(token)}`;
  const path = n ? `${root}/runs/${encodeURIComponent(n)}` : root;
  const data = useQuery({
    queryKey: ['protocol', token, n ?? null],
    queryFn: () => api<(SharedProtocol & { kind?: 'run' }) | SharedCollection>(path),
    retry: false,
  });

  if (data.isLoading) return <FullScreenSpinner />;
  if (!data.data) return <Unavailable />;
  if ('kind' in data.data && data.data.kind === 'collection') {
    // Sammel-Link ohne Nummer: Startseite; eine Nummer bei einem Einzel-Link gibt es nicht
    return n ? <Unavailable /> : <CollectionIndex token={token} data={data.data} />;
  }
  return <SharedProtocolView token={token} data={data.data as SharedProtocol} base={path} inCollection={!!n} />;
}
