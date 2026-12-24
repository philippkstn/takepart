import type { AddinLink } from '@slides/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, Plus, RefreshCw, Unlink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { googleAppsScript } from '../../lib/googleScript.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { useConfirm } from '../ConfirmDialog.tsx';
import { Spinner, useToast } from '../ui.tsx';

/**
 * Assistent „PowerPoint-Add-in verbinden“ in zwei Schritten: Add-in installieren (einmal
 * je Gerät), dann in PowerPoint öffnen und den Code einfügen. Mit `target="google"` dasselbe
 * für die Seitenleiste in Google Slides: Apps Script einfügen (einmal je Präsentation), Code eingeben. Der Code gilt zehn Minuten und einmal (Server: `addin.ts`);
 * ob er eingelöst ist, fragt der Assistent alle zwei Sekunden ab.
 */

type Step = 'overview' | 'install' | 'code';
/** Windows und PowerPoint im Browser gehen gleich (Mein Add-In hochladen) */
type Platform = 'mac' | 'windows';

const STEPS: { key: Exclude<Step, 'overview'>; label: string }[] = [
  { key: 'install', label: 'Add-in installieren' },
  { key: 'code', label: 'Verbinden' },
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

export function AddinWizard({
  presentationId,
  onClose,
  onConnected,
  target = 'powerpoint',
  googleLinked = true,
}: {
  presentationId: number;
  onClose: () => void;
  /** PowerPoint-Add-in oder Google-Slides-Seitenleiste */
  target?: 'powerpoint' | 'google';
  /** Google: Ist die Präsentation schon mit Google Slides verknüpft? (sonst Hinweis) */
  googleLinked?: boolean;
  /** Verbindung steht – der Dialog schließt sich, der Editor zeigt das Schicken der Folien */
  onConnected: (device: string) => void;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step | null>(null);
  const [platform, setPlatform] = useState<Platform>(IS_MAC ? 'mac' : 'windows');
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /** Code liegt in der Zwischenablage (`null` = noch offen, `false` = ging nicht) */
  const [copied, setCopied] = useState<boolean | null>(null);
  const [now, setNow] = useState(Date.now());
  const pairingRef = useRef<Pairing | null>(null);
  pairingRef.current = pairing;
  const manifestUrl = `${location.origin}/office/manifest.xml`;
  const google = target === 'google';
  const app = google ? 'Google Slides' : 'PowerPoint';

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
    if (step === 'code' && connected) onConnected(connected.device ?? app);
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
  const dialog = useDialog(close);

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
    <div ref={dialog} className="dialog-backdrop is-top" role="dialog" aria-modal="true" aria-labelledby="addin-title" onClick={close}>
      <div className="dialog card card-pad stack addin-wizard" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 id="addin-title">{google ? 'Google-Slides-Seitenleiste einrichten' : 'PowerPoint-Add-in verbinden'}</h2>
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
            <div className="actions">
              <button className="btn btn-primary" onClick={() => setStep('install')}>
                <Plus /> Weiteres Gerät
              </button>
            </div>
          </>
        )}

        {step === 'install' && google && (
          <>
            {!googleLinked && (
              <div className="wizard-note small">
                Zuerst unter <strong>Importieren → Google Slides</strong> den Freigabelink der Präsentation eintragen – abgeglichen wird
                darüber.
              </div>
            )}
            <ol className="small addin-howto">
              <li>
                <button className="btn btn-small" onClick={() => void copy(googleAppsScript(location.origin), 'Script')}>
                  <Copy /> Script kopieren
                </button>
              </li>
              <li>
                In Google Slides <strong>Erweiterungen → Apps Script</strong> öffnen, den Inhalt durch das Script ersetzen und speichern.
              </li>
              <li>
                Präsentation neu laden, dann <strong>TakePart → Seitenleiste öffnen</strong> (beim ersten Mal den Zugriff erlauben).
              </li>
            </ol>
            <details className="small addin-more">
              <summary>Warum ein Script?</summary>
              <p>
                Google zeigt Seitenleisten nur über Apps Script. Es gehört zu dieser Präsentation, läuft in deinem Google-Konto und darf nur
                diese Präsentation bearbeiten. Einmal je Präsentation einfügen – Kopien der Präsentation bringen es mit.
              </p>
            </details>
            <div className="actions">
              <span className="small faint">Schon eingerichtet? Einfach weiter.</span>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setStep('code');
                  if (!pairingRef.current) newCode();
                }}
              >
                Weiter
              </button>
            </div>
          </>
        )}

        {step === 'install' && !google && (
          <>
            <div className="segmented" role="group" aria-label="System">
              {(
                [
                  ['mac', 'Mac'],
                  ['windows', 'Windows oder Browser'],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={platform === key} onClick={() => setPlatform(key)}>
                  {label}
                </button>
              ))}
            </div>
            <ol className="small addin-howto">
              <li>
                <a className="btn btn-small" href="/office/manifest.xml" download="takepart-powerpoint.xml">
                  <Download /> Datei herunterladen
                </a>
              </li>
              {platform === 'mac' ? (
                <>
                  <li>
                    Im Finder <strong>⇧⌘G</strong> drücken, diesen Ordner öffnen und die Datei hineinlegen:
                    <span className="row addin-path">
                      <code>{MAC_FOLDER}</code>
                      <button className="icon-btn" onClick={() => void copy(MAC_FOLDER, 'Ordner')} aria-label="Ordner kopieren">
                        <Copy />
                      </button>
                    </span>
                  </li>
                  <li>PowerPoint neu starten.</li>
                </>
              ) : (
                <li>
                  In PowerPoint <strong>Start → Add-ins → Mein Add-In hochladen</strong> und die Datei wählen.
                </li>
              )}
            </ol>
            <details className="small addin-more">
              <summary>Hilfe und Installation für die Firma</summary>
              <ul className="addin-howto">
                {platform === 'mac' ? (
                  <li>Gibt es den Ordner „wef“ nicht, einfach anlegen.</li>
                ) : (
                  <li>
                    „Mein Add-In hochladen“ fehlt? Datei in einen freigegebenen Ordner legen, ihn unter{' '}
                    <strong>Datei → Optionen → Trust Center → Vertrauenswürdige Add-In-Kataloge</strong> eintragen („Im Menü anzeigen“),
                    PowerPoint neu starten und unter <strong>Start → Add-ins → Freigegebener Ordner</strong> TakePart wählen.
                  </li>
                )}
                <li>
                  Für alle in der Firma: Die IT lädt diese Adresse im <strong>Microsoft 365 Admin Center → Integrierte Apps</strong> hoch.
                  <span className="row addin-path">
                    <code>{manifestUrl}</code>
                    <button className="icon-btn" onClick={() => void copy(manifestUrl, 'Adresse')} aria-label="Adresse kopieren">
                      <Copy />
                    </button>
                  </span>
                </li>
              </ul>
            </details>
            <div className="actions">
              <span className="small faint">Schon installiert? Einfach weiter.</span>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setStep('code');
                  if (!pairingRef.current) newCode();
                }}
              >
                Weiter
              </button>
            </div>
          </>
        )}

        {step === 'code' && (
          <>
            <p className="small">
              {google ? (
                <>
                  In Google Slides <strong>TakePart → Seitenleiste öffnen</strong> und diesen Code einfügen
                </>
              ) : (
                <>
                  In PowerPoint <strong>Start → TakePart</strong> öffnen und diesen Code einfügen
                </>
              )}
              {copied ? (
                <>
                  {' '}
                  – er ist schon kopiert (<strong>{PASTE}</strong>).
                </>
              ) : (
                '.'
              )}
            </p>
            <div className="pair-code" aria-live="polite">
              {pairing && expiresIn > 0 ? (
                <>
                  <span className="row">
                    <strong>{pairing.code}</strong>
                    <button
                      className="icon-btn"
                      onClick={() => void copy(pairing.code, 'Code').then((ok) => ok && setCopied(true))}
                      aria-label="Code kopieren"
                      title="Code kopieren"
                    >
                      {copied ? <Check /> : <Copy />}
                    </button>
                  </span>
                  <span className="row small muted">
                    <Spinner /> Warte auf {app} … noch {Math.floor(expiresIn / 60)}:{String(expiresIn % 60).padStart(2, '0')}
                  </span>
                </>
              ) : pairing ? (
                <>
                  <span className="muted">Der Code ist abgelaufen.</span>
                  <button className="btn btn-small" onClick={newCode} disabled={creating}>
                    <RefreshCw /> Neuer Code
                  </button>
                </>
              ) : (
                <Spinner />
              )}
            </div>
            <p className="small faint">
              {google ? 'Kein Menü „TakePart“? Präsentation neu laden.' : 'Kein TakePart-Knopf? PowerPoint neu starten.'}
            </p>
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setStep('install')}>
                Zurück
              </button>
            </div>
          </>
        )}

        {error && <div className="error-box">{error}</div>}
      </div>
    </div>
  );
}
