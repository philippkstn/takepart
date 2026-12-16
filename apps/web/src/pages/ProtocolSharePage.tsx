import { formatBytes } from '@slides/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, ExternalLink, FileText } from 'lucide-react';
import { useParams } from 'react-router';
import { LegalLinks } from '../components/LegalLinks.tsx';
import { PdfButton, PrintButton, ProtocolView, type ProtocolData } from '../components/protocol/ProtocolView.tsx';
import { FullScreenSpinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';

/** Dateien und Links der im Lauf freigegebenen Folien (nur mit „Dateien einschließen“) */
export interface SharedDownloads {
  title: string;
  files: { n: number; name: string; size: number; open: boolean }[];
  links: { label: string; url: string }[];
}

/** Adresse einer Datei: über Token und Nummer – die Kennung der Datei verlässt den Server nicht */
const sharedFileUrl = (token: string, f: SharedDownloads['files'][number]) =>
  `/api/protocol/${encodeURIComponent(token)}/files/${f.n}/${encodeURIComponent(f.name)}${f.open ? '?open=1' : ''}`;

/** Nur am Bildschirm (nicht im Druck/PDF – dort wären die Links tot) */
function ProtocolDownloads({ token, items }: { token: string; items: SharedDownloads[] }) {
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
                  href={sharedFileUrl(token, f)}
                  {...(f.open ? { target: '_blank', rel: 'noopener noreferrer' } : { download: f.name })}
                >
                  <FileText aria-hidden />
                  <span className="grow downloads-name">{f.name}</span>
                  <span className="small faint tabular">{formatBytes(f.size)}</span>
                  {f.open ? <ExternalLink aria-hidden className="downloads-action" /> : <Download aria-hidden className="downloads-action" />}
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

/**
 * Geteiltes Fotoprotokoll (`/p/:token`) – ohne Admin-Navigation, druckbar.
 * Enthält Kartentexte und Freitexte; Namen nur, wenn die Moderation sie nicht weggelassen hat,
 * Folien und freigegebene Dateien nur, wenn sie mitgeteilt wurden.
 */
export default function ProtocolSharePage() {
  const { token = '' } = useParams();
  const data = useQuery({
    queryKey: ['protocol', token],
    queryFn: () => api<ProtocolData & { downloads?: SharedDownloads[] }>(`/api/protocol/${encodeURIComponent(token)}`),
    retry: false,
  });

  if (data.isLoading) return <FullScreenSpinner />;
  if (!data.data) {
    return (
      <div className="center-screen">
        <div className="card card-pad stack" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1>Nicht verfügbar</h1>
          <p className="muted">Dieses Fotoprotokoll wurde nicht (mehr) geteilt.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <ProtocolView
        run={data.data}
        showSlides={!!data.data.withSlides}
        toolbar={
          <>
            <div className="protocol-toolbar no-print">
              <span className="grow" />
              <PrintButton />
              <PdfButton run={data.data} />
            </div>
            {!!data.data.downloads?.length && <ProtocolDownloads token={token} items={data.data.downloads} />}
          </>
        }
      />
      <footer className="protocol-footer no-print">
        <LegalLinks />
      </footer>
    </>
  );
}
