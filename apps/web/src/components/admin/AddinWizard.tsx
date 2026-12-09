import type { AddinLink } from '@slides/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, Plus, RefreshCw, Unlink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { useEscape } from '../../lib/useEscape.ts';
import { useConfirm } from '../ConfirmDialog.tsx';
import { Spinner, useToast } from '../ui.tsx';

/**
 * Assistent „Mit PowerPoint verbinden“: Add-in installieren, in PowerPoint öffnen,
 * Code eingeben, verbunden. Der Code gilt zehn Minuten und einmal (Server: `addin.ts`);
 * ob er eingelöst ist, fragt der Assistent alle zwei Sekunden ab.
 */

type Step = 'overview' | 'install' | 'open' | 'code' | 'done';
type Platform = 'windows' | 'mac' | 'web' | 'org';

const STEPS: { key: Exclude<Step, 'overview'>; label: string }[] = [
  { key: 'install', label: 'Installieren' },
  { key: 'open', label: 'Öffnen' },
  { key: 'code', label: 'Code' },
  { key: 'done', label: 'Fertig' },
];

/**
 * Code in die Zwischenablage – noch im Klick aufrufen, auch wenn der Code erst kommt:
 * Safari erlaubt das Schreiben nur in der Nutzeraktion, ein `ClipboardItem` mit Promise
 * hält sie offen. Ohne Unterstützung danach mit `writeText` (klappt in Chrome meist noch).
 */
function copyWhenReady(code: Promise<string | null>): Promise<boolean> {
  const text = code.then((c) => {
    if (!c) throw new Error('kein Code');
    return c;
  });
  const write =
    typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write
      ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((c) => new Blob([c], { type: 'text/plain' })) })])
      : text.then((c) => navigator.clipboard.writeText(c));
  return write.then(
    () => true,
    () => false,
  );
}

const IS_MAC = /Mac/.test(navigator.userAgent);
const PASTE = IS_MAC ? '⌘V' : 'Strg+V';

const MAC_FOLDER = '~/Library/Containers/com.microsoft.Powerpoint/Data/Documents/wef';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie';

interface Pairing {
  id: number;
  code: string;
  expiresAt: string;
}

export function AddinWizard({ presentationId, onClose }: { presentationId: number; onClose: () => void }) {
  const confirm = useConfirm();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step | null>(null);
  const [platform, setPlatform] = useState<Platform>(() => (/Mac/.test(navigator.userAgent) ? 'mac' : 'windows'));
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /** Code liegt in der Zwischenablage (`null` = noch offen, `false` = ging nicht) */
  const [copied, setCopied] = useState<boolean | null>(null);
  const [now, setNow] = useState(Date.now());
  const pairingRef = useRef<Pairing | null>(null);
  pairingRef.current = pairing;
  const manifestUrl = `${location.origin}/office/manifest.xml`;

  const links = useQuery({
    queryKey: ['addin-links', presentationId],
    queryFn: () => api<{ links: AddinLink[] }>(`/api/presentations/${presentationId}/addin`),
    // Während der Code steht: abfragen, ob das Add-in ihn eingelöst hat
    refetchInterval: step === 'code' && pairing ? 2000 : false,
  });

  // Erster Schritt: schon verbunden → Übersicht, sonst Installation
  useEffect(() => {
    if (step === null && links.data) setStep(links.data.links.length > 0 ? 'overview' : 'install');
  }, [step, links.data]);

  const connected = pairing ? links.data?.links.find((l) => l.id === pairing.id) : undefined;
  useEffect(() => {
    if (step === 'code' && connected) setStep('done');
  }, [step, connected]);

  const expiresIn = pairing ? Math.max(0, Math.round((new Date(pairing.expiresAt).getTime() - now) / 1000)) : 0;
  useEffect(() => {
    if (step !== 'code' || !pairing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step, pairing]);

  const fetchCode = async (): Promise<string | null> => {
    setCreating(true);
    setError(null);
    try {
      const old = pairingRef.current;
      const next = await api<Pairing>(`/api/presentations/${presentationId}/addin/code`, { body: {} });
      setNow(Date.now());
      setPairing(next);
      // Den alten Code gleich verwerfen
      if (old) void api(`/api/presentations/${presentationId}/addin/${old.id}`, { method: 'DELETE' }).catch(() => undefined);
      return next.code;
    } catch (err) {
      setError(errorMessage(err));
      return null;
    } finally {
      setCreating(false);
    }
  };

  /** Neuen Code holen und gleich in die Zwischenablage legen – nur aus einem Klick aufrufen */
  const requested = useRef(false);
  const newCode = () => {
    requested.current = true;
    setCopied(null);
    void copyWhenReady(fetchCode()).then(setCopied);
  };

  // Fallback, falls der Schritt ohne Klick erreicht wird (StrictMode ruft Effekte doppelt auf)
  useEffect(() => {
    if (step === 'code' && !pairingRef.current && !requested.current) newCode();
  }, [step]);

  const close = () => {
    // Nicht eingelöster Code: verwerfen (verfiele sonst erst nach zehn Minuten)
    const open = pairingRef.current;
    if (open && !links.data?.links.some((l) => l.id === open.id)) {
      void api(`/api/presentations/${presentationId}/addin/${open.id}`, { method: 'DELETE' }).catch(() => undefined);
    }
    onClose();
  };
  useEscape(close);

  const disconnect = async (link: AddinLink) => {
    const ok = await confirm({
      title: 'Verbindung trennen?',
      text: `${link.device ?? 'PowerPoint'} kann danach nicht mehr abgleichen. Die Folien bleiben.`,
      confirmLabel: 'Trennen',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/presentations/${presentationId}/addin/${link.id}`, { method: 'DELETE' });
      const data = await queryClient.fetchQuery({
        queryKey: ['addin-links', presentationId],
        queryFn: () => api<{ links: AddinLink[] }>(`/api/presentations/${presentationId}/addin`),
      });
      if (data.links.length === 0 && step === 'overview') setStep('install');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const copy = async (text: string, label: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} kopiert`);
      return true;
    } catch {
      toast('Kopieren ging nicht – bitte von Hand markieren', 'error');
      return false;
    }
  };

  const index = STEPS.findIndex((s) => s.key === step);

  return (
    <div className="dialog-backdrop is-top" role="dialog" aria-modal="true" aria-labelledby="addin-title" onClick={close}>
      <div className="dialog card card-pad stack addin-wizard" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 id="addin-title">Mit PowerPoint verbinden</h2>
          <button className="icon-btn" onClick={close} aria-label="Schließen" autoFocus>
            <X />
          </button>
        </div>

        {index >= 0 && (
          <ol className="wizard-steps" aria-label="Schritte">
            {STEPS.map((s, i) => (
              <li
                key={s.key}
                className={i < index ? 'is-done' : i === index ? 'is-current' : ''}
                aria-current={i === index ? 'step' : undefined}
              >
                <span className="wizard-step-number">{i < index ? <Check /> : i + 1}</span>
                {s.label}
              </li>
            ))}
          </ol>
        )}

        {step === null && (
          <div className="row muted">
            <Spinner /> Lade …
          </div>
        )}

        {step === 'overview' && (
          <>
            <p className="muted small">Verbunden:</p>
            <ul className="addin-links">
              {links.data?.links.map((link) => (
                <li key={link.id} className="row-between">
                  <span className="addin-link-text">
                    <strong>{link.device ?? 'PowerPoint'}</strong>
                    <span className="small faint">
                      verbunden {when(link.connectedAt)} · zuletzt genutzt {when(link.lastUsedAt)}
                    </span>
                  </span>
                  <button className="btn btn-ghost btn-small" onClick={() => void disconnect(link)}>
                    <Unlink /> Trennen
                  </button>
                </li>
              ))}
            </ul>
            <div className="row">
              <button className="btn btn-primary" onClick={() => setStep('install')}>
                <Plus /> Weiteres Gerät
              </button>
            </div>
          </>
        )}

        {step === 'install' && (
          <>
            <p className="muted small">Einmal pro Gerät: TakePart in PowerPoint hinzufügen.</p>
            <div className="segmented" role="group" aria-label="Plattform">
              {(
                [
                  ['mac', 'Mac'],
                  ['windows', 'Windows'],
                  ['web', 'Im Browser'],
                  ['org', 'Für die Firma'],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={platform === key} onClick={() => setPlatform(key)}>
                  {label}
                </button>
              ))}
            </div>
            <ol className="small addin-howto">
              {platform !== 'org' && (
                <li>
                  <a className="btn btn-small" href="/office/manifest.xml" download="takepart-powerpoint.xml">
                    <Download /> Datei herunterladen
                  </a>
                </li>
              )}
              {platform === 'mac' && (
                <>
                  <li>
                    Im Finder <strong>⇧⌘G</strong> drücken, diesen Ordner einfügen und die Datei hineinlegen:
                    <span className="row addin-path">
                      <code>{MAC_FOLDER}</code>
                      <button className="icon-btn" onClick={() => void copy(MAC_FOLDER, 'Ordner')} aria-label="Ordner kopieren">
                        <Copy />
                      </button>
                    </span>
                    <span className="faint">Gibt es den Ordner „wef“ nicht, einfach anlegen.</span>
                  </li>
                  <li>PowerPoint neu starten.</li>
                </>
              )}
              {(platform === 'windows' || platform === 'web') && (
                <li>
                  In PowerPoint{platform === 'web' ? ' im Browser' : ''}: <strong>Start → Add-ins → Mein Add-In hochladen</strong> und die
                  Datei wählen.
                </li>
              )}
              {platform === 'org' && (
                <>
                  <li>
                    Die IT stellt TakePart für alle bereit:{' '}
                    <strong>Microsoft 365 Admin Center → Integrierte Apps → Benutzerdefinierte Apps hochladen</strong>.
                  </li>
                  <li>
                    Diese Adresse angeben:
                    <span className="row addin-path">
                      <code>{manifestUrl}</code>
                      <button className="icon-btn" onClick={() => void copy(manifestUrl, 'Adresse')} aria-label="Adresse kopieren">
                        <Copy />
                      </button>
                    </span>
                    <span className="faint">Bis es überall erscheint, kann es einige Stunden dauern.</span>
                  </li>
                </>
              )}
            </ol>
            {platform === 'windows' && (
              <details className="small addin-more">
                <summary>„Mein Add-In hochladen“ fehlt?</summary>
                <ol className="addin-howto">
                  <li>
                    Die Datei in einen freigegebenen Ordner legen (Ordner → Eigenschaften → Freigabe) und den Pfad merken, z. B.{' '}
                    <code>{'\\\\PC\\Add-ins'}</code>.
                  </li>
                  <li>
                    <strong>Datei → Optionen → Trust Center → Einstellungen → Vertrauenswürdige Add-In-Kataloge</strong>: Pfad hinzufügen,
                    „Im Menü anzeigen“ ankreuzen, PowerPoint neu starten.
                  </li>
                  <li>
                    <strong>Start → Add-ins → Erweitert → Freigegebener Ordner</strong> → TakePart.
                  </li>
                </ol>
              </details>
            )}
            <div className="row">
              <button className="btn btn-primary" onClick={() => setStep('open')}>
                Erledigt – weiter
              </button>
            </div>
          </>
        )}

        {step === 'open' && (
          <>
            <p className="small">
              Öffne deine Präsentation in PowerPoint und klicke auf <strong>Start → TakePart</strong>. Rechts erscheint ein Feld für den
              Code.
            </p>
            <p className="small faint">Kein TakePart-Knopf? PowerPoint neu starten oder unter Start → Add-ins nachsehen.</p>
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setStep('install')}>
                Zurück
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setStep('code');
                  if (!pairingRef.current) newCode();
                }}
              >
                Code anzeigen
              </button>
            </div>
          </>
        )}

        {step === 'code' && (
          <>
            <p className="small">
              {copied ? (
                <>
                  Der Code ist kopiert – in PowerPoint einfach mit <strong>{PASTE}</strong> einfügen.
                </>
              ) : (
                'Gib diesen Code in PowerPoint ein:'
              )}
            </p>
            <div className="pair-code" aria-live="polite">
              {pairing && expiresIn > 0 ? (
                <>
                  <span className="row">
                    <strong>{pairing.code}</strong>
                    <button
                      className="icon-btn"
                      onClick={() => void copy(pairing.code, 'Code')}
                      aria-label="Code kopieren"
                      title="Code kopieren"
                    >
                      {copied ? <Check /> : <Copy />}
                    </button>
                  </span>
                  <span className="small faint">
                    noch {Math.floor(expiresIn / 60)}:{String(expiresIn % 60).padStart(2, '0')} Min. gültig
                  </span>
                </>
              ) : pairing ? (
                <span className="muted">Der Code ist abgelaufen.</span>
              ) : (
                <Spinner />
              )}
            </div>
            {pairing && expiresIn > 0 && (
              <span className="row small muted">
                <Spinner /> Warte auf PowerPoint …
              </span>
            )}
            <p className="small faint">PowerPoint darf danach nur diese eine Präsentation aktualisieren.</p>
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setStep('open')}>
                Zurück
              </button>
              {pairing && expiresIn > 0 && (
                <button
                  className="btn"
                  onClick={() => {
                    void copy(pairing.code, 'Code').then((ok) => ok && setCopied(true));
                  }}
                >
                  <Copy /> Kopieren
                </button>
              )}
              <button className="btn" onClick={newCode} disabled={creating}>
                <RefreshCw /> Neuer Code
              </button>
            </div>
          </>
        )}

        {step === 'done' && (
          <>
            <div className="addin-connected">
              <Check />
              <span>
                Verbunden mit <strong>{connected?.device ?? 'PowerPoint'}</strong>
              </span>
            </div>
            <p className="small">PowerPoint schickt deine Folien jetzt zu TakePart. Das dauert einen Moment.</p>
            <p className="small faint">
              Später etwas in PowerPoint geändert? Dort auf <strong>Mit TakePart abgleichen</strong> klicken.
            </p>
            <div className="row">
              <button className="btn btn-primary" onClick={onClose}>
                Fertig
              </button>
            </div>
          </>
        )}

        {error && <div className="error-box">{error}</div>}
      </div>
    </div>
  );
}
