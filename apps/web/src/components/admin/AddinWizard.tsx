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
  { key: 'done', label: 'Verbunden' },
];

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

  const newCode = async () => {
    setCreating(true);
    setError(null);
    try {
      const old = pairingRef.current;
      const next = await api<Pairing>(`/api/presentations/${presentationId}/addin/code`, { body: {} });
      setNow(Date.now());
      setPairing(next);
      // Den alten Code gleich verwerfen
      if (old) void api(`/api/presentations/${presentationId}/addin/${old.id}`, { method: 'DELETE' }).catch(() => undefined);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  // Nur einmal anfordern (StrictMode ruft Effekte doppelt auf)
  const requested = useRef(false);
  useEffect(() => {
    if (step === 'code' && !pairingRef.current && !requested.current) {
      requested.current = true;
      void newCode();
    }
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

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} kopiert`);
    } catch {
      toast('Kopieren ging nicht – bitte von Hand markieren', 'error');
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
              <li key={s.key} className={i < index ? 'is-done' : i === index ? 'is-current' : ''} aria-current={i === index ? 'step' : undefined}>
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
            <p className="muted small">
              Mit dem TakePart-Add-in gleichst du die Präsentation direkt aus PowerPoint ab – ohne PDF-Export und Dateiauswahl. Diese
              Geräte sind verbunden:
            </p>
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
                <Plus /> Weiteres Gerät verbinden
              </button>
            </div>
          </>
        )}

        {step === 'install' && (
          <>
            <p className="muted small">
              Das Add-in fügt PowerPoint auf der Registerkarte <strong>Start</strong> den Knopf <strong>TakePart</strong> hinzu. Einmal je
              Gerät (bzw. Browser) installieren – dafür brauchst du die Manifest-Datei:
            </p>
            <div className="row addin-manifest">
              <a className="btn" href="/office/manifest.xml" download="takepart-powerpoint.xml">
                <Download /> Manifest herunterladen
              </a>
              <button className="btn btn-ghost" onClick={() => void copy(manifestUrl, 'Adresse')}>
                <Copy /> Adresse kopieren
              </button>
            </div>
            <div className="segmented" role="group" aria-label="Plattform">
              {(
                [
                  ['windows', 'Windows'],
                  ['mac', 'Mac'],
                  ['web', 'Im Web'],
                  ['org', 'Organisation'],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={platform === key} onClick={() => setPlatform(key)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="small addin-howto">
              {platform === 'windows' && (
                <ol>
                  <li>
                    Die Manifest-Datei in einen freigegebenen Ordner legen (Explorer: Ordner → Eigenschaften → Freigabe) und den
                    Netzwerkpfad merken, z. B. <code>{'\\\\PC\\Add-ins'}</code>.
                  </li>
                  <li>
                    In PowerPoint <strong>Datei → Optionen → Trust Center → Einstellungen für das Trust Center → Vertrauenswürdige
                    Add-In-Kataloge</strong>: den Pfad als Katalog hinzufügen, „Im Menü anzeigen“ ankreuzen, PowerPoint neu starten.
                  </li>
                  <li>
                    <strong>Start → Add-ins → Erweitert</strong>, oben <strong>Freigegebener Ordner</strong>, TakePart wählen und
                    hinzufügen.
                  </li>
                  <li className="faint">
                    Mit einem Microsoft-365-Konto gibt es unter Meine Add-ins teils auch „Mein Add-In hochladen“ – das geht schneller. In
                    Organisationen stellt es am einfachsten die IT bereit (siehe „Organisation“).
                  </li>
                </ol>
              )}
              {platform === 'mac' && (
                <ol>
                  <li>
                    Im Finder <strong>⇧⌘G</strong> drücken und diesen Ordner öffnen (falls es <code>wef</code> nicht gibt, anlegen):
                    <span className="row addin-path">
                      <code>{MAC_FOLDER}</code>
                      <button className="icon-btn" onClick={() => void copy(MAC_FOLDER, 'Ordner')} aria-label="Ordner kopieren">
                        <Copy />
                      </button>
                    </span>
                  </li>
                  <li>Die heruntergeladene Manifest-Datei dort hineinlegen.</li>
                  <li>
                    PowerPoint neu starten, dann <strong>Start → Add-ins</strong> – dort steht TakePart.
                  </li>
                </ol>
              )}
              {platform === 'web' && (
                <ol>
                  <li>Die Präsentation in PowerPoint im Web öffnen (OneDrive oder SharePoint).</li>
                  <li>
                    <strong>Start → Add-ins</strong>, dann <strong>Weitere Einstellungen</strong> bzw. „Weitere Add-ins“.
                  </li>
                  <li>
                    <strong>Mein Add-In hochladen</strong> wählen und die heruntergeladene Datei hochladen. Das gilt nur für diesen Browser.
                  </li>
                </ol>
              )}
              {platform === 'org' && (
                <ol>
                  <li>
                    Microsoft-365-Admins stellen das Add-in für alle bereit: <strong>Microsoft 365 Admin Center → Einstellungen →
                    Integrierte Apps → Benutzerdefinierte Apps hochladen</strong>.
                  </li>
                  <li>Als Quelle die Manifest-Adresse oder -Datei angeben und festlegen, wer es bekommt.</li>
                  <li className="faint">Bis es in PowerPoint erscheint, kann es einige Stunden dauern.</li>
                </ol>
              )}
              <p className="faint">Microsoft benennt die Menüs gelegentlich um – im Zweifel in der Office-Hilfe nach „Add-In querladen“ suchen.</p>
            </div>
            <div className="row">
              <button className="btn btn-primary" onClick={() => setStep('open')}>
                Installiert – weiter
              </button>
            </div>
          </>
        )}

        {step === 'open' && (
          <>
            <ol className="small addin-howto">
              <li>Die Präsentation in PowerPoint öffnen (am besten gespeichert in OneDrive oder auf dem Rechner).</li>
              <li>
                Auf der Registerkarte <strong>Start</strong> ganz rechts auf <strong>TakePart</strong> klicken. Rechts öffnet sich der
                Seitenbereich und fragt nach einem Code.
              </li>
            </ol>
            <p className="small faint">
              Kein Knopf zu sehen? Unter <strong>Start → Add-ins</strong> steht TakePart ebenfalls. Notfalls PowerPoint neu starten.
            </p>
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setStep('install')}>
                Zurück
              </button>
              <button className="btn btn-primary" onClick={() => setStep('code')}>
                Seitenbereich ist offen – weiter
              </button>
            </div>
          </>
        )}

        {step === 'code' && (
          <>
            <p className="muted small">Gib diesen Code im Seitenbereich in PowerPoint ein:</p>
            <div className="pair-code" aria-live="polite">
              {pairing && expiresIn > 0 ? (
                <>
                  <strong>{pairing.code}</strong>
                  <span className="small faint">
                    gültig noch {Math.floor(expiresIn / 60)}:{String(expiresIn % 60).padStart(2, '0')} Min. · nur einmal verwendbar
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
            <p className="small faint">
              Das Add-in darf danach nur diese Präsentation abgleichen – mit deinen Rechten. Verlierst du das Bearbeitungsrecht oder trennst
              die Verbindung, kann es nichts mehr.
            </p>
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setStep('open')}>
                Zurück
              </button>
              <button className="btn" onClick={() => void newCode()} disabled={creating}>
                <RefreshCw /> Neuen Code erzeugen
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
            <p className="muted small">
              Klicke im Seitenbereich auf <strong>Mit TakePart abgleichen</strong>, sobald du in PowerPoint etwas geändert hast. Neue
              Folien erscheinen an der passenden Stelle, eigene Abstimmungen bleiben, wo sie sind. Vor jedem Abgleich entsteht eine Version.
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
