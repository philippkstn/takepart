import { formatBytes, type DownloadItem, type ParticipantView } from '@slides/shared';
import { Download, ExternalLink, FileText, X } from 'lucide-react';
import { useEffect, useState } from 'react';

/** Gesehene Datei-Folien je Tab (sessionStorage) – geteilt von Kopfzeilen-Knopf und Folie */
const SEEN_EVENT = 'takepart-downloads-seen';
const seenKey = (token: string) => `takepart-downloads-seen:${token}`;
function readSeen(token: string): number[] {
  try {
    return JSON.parse(sessionStorage.getItem(seenKey(token)) ?? '[]') as number[];
  } catch {
    return [];
  }
}
function markSeen(token: string, ids: number[]) {
  const seen = readSeen(token);
  const next = [...new Set([...seen, ...ids])];
  if (next.length === seen.length) return;
  sessionStorage.setItem(seenKey(token), JSON.stringify(next));
  window.dispatchEvent(new Event(SEEN_EVENT));
}

/**
 * Freigegebene Dateien und Links – oben in der Kopfzeile, auf jeder Folie.
 * Neue Freigaben markiert ein Punkt, bis das Blatt geöffnet oder auf der Folie etwas geladen wurde (je Tab).
 */
export function DownloadsButton({ view, token }: { view: ParticipantView; token: string }) {
  const [open, setOpen] = useState(false);
  const ids = view.downloads.map((d) => d.slideId);
  const [seen, setSeen] = useState<number[]>(() => readSeen(token));
  useEffect(() => {
    const update = () => setSeen(readSeen(token));
    window.addEventListener(SEEN_EVENT, update);
    return () => window.removeEventListener(SEEN_EVENT, update);
  }, [token]);
  const fresh = ids.some((id) => !seen.includes(id));
  useEffect(() => {
    if (!open) return;
    markSeen(token, ids);
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- beim Öffnen und bei neuen Freigaben
  }, [open, ids.join(',')]);
  if (view.downloads.length === 0) return null;
  const count = view.downloads.reduce((n, d) => n + d.files.length + d.links.length, 0);
  return (
    <>
      <button className="pill parking-pill downloads-pill" aria-label={`Dateien (${count})`} onClick={() => setOpen(true)}>
        <Download />
        <span className="downloads-label">Dateien</span>
        <span className="tabular">
          <span className="pill-sep">· </span>
          {count}
        </span>
        {fresh && <span className="downloads-new" aria-label="neu" />}
      </button>
      {open && (
        <div className="sheet-backdrop" onClick={() => setOpen(false)}>
          <div className="sheet card card-pad stack anim-rise" role="dialog" aria-label="Dateien" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <h2>Dateien</h2>
              <button className="icon-btn" aria-label="Schließen" onClick={() => setOpen(false)}>
                <X />
              </button>
            </div>
            {view.downloads.map((d) => (
              <section key={d.slideId} className="stack-s">
                {view.downloads.length > 1 && <h3 className="downloads-group">{d.title}</h3>}
                <DownloadList item={d} token={token} />
              </section>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * „Geöffnet“ fürs Steuerpult melden – nebenbei, ohne auf die Antwort zu warten (`keepalive`:
 * die Meldung kommt auch an, wenn der Link die Seite verlässt). Fehler sind egal.
 */
function reportOpened(token: string, slideId: number, item: string) {
  markSeen(token, [slideId]);
  void fetch('/api/p/downloaded', {
    method: 'POST',
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Participant': token },
    body: JSON.stringify({ slideId, item }),
  }).catch(() => undefined);
}

/** Dateien und Links einer Datei-Folie */
export function DownloadList({ item, token }: { item: DownloadItem; token: string }) {
  return (
    <ul className="downloads-list">
      {item.files.map((f) => (
        <li key={f.url}>
          <a
            className="downloads-item"
            href={f.url}
            // PDFs je nach Wahl der Moderation im neuen Tab (`?open=1` in der Adresse), sonst herunterladen
            {...(f.open ? { target: '_blank', rel: 'noopener noreferrer' } : { download: f.name })}
            onClick={() => reportOpened(token, item.slideId, f.key)}
          >
            <FileText aria-hidden />
            <span className="grow downloads-name">{f.name}</span>
            <span className="small faint tabular">{formatBytes(f.size)}</span>
            {f.open ? <ExternalLink aria-hidden className="downloads-action" /> : <Download aria-hidden className="downloads-action" />}
          </a>
        </li>
      ))}
      {item.links.map((l, i) => (
        <li key={`${l.url}-${i}`}>
          <a
            className="downloads-item"
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => reportOpened(token, item.slideId, l.key)}
          >
            <ExternalLink aria-hidden />
            <span className="grow downloads-name">{l.label}</span>
            <span className="small faint">Link</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
