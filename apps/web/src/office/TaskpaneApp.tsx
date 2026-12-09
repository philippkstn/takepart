import { normalizePairingCode, PAIRING_MINUTES } from '@slides/shared';
import { Check, ExternalLink, Link2, RefreshCw, Unlink } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { syncSummary, confirmRemoval, SyncProgressBar } from '../components/admin/GoogleSource.tsx';
import { useConfirm } from '../components/ConfirmDialog.tsx';
import { BrandMark, Spinner } from '../components/ui.tsx';
import { api, ApiError, errorMessage, setApiToken } from '../lib/api.ts';
import { syncWithPowerPoint, type SyncProgress } from '../lib/sourceSync.ts';
import {
  deviceLabel,
  linkedPresentation,
  OfficeFileError,
  officeHost,
  readPresentation,
  rememberPresentation,
  storedToken,
  storeToken,
} from './office.ts';

/**
 * Seitenbereich des PowerPoint-Add-ins: mit dem Code aus dem Editor verbinden, dann
 * die geöffnete Präsentation per Knopfdruck abgleichen – derselbe Kern wie der
 * Datei-Abgleich im Editor (`syncWithPowerPoint`), nur holt PowerPoint PPTX und PDF.
 */

type State =
  | { kind: 'loading' }
  | { kind: 'outside' }
  | { kind: 'pair'; notice?: string }
  | { kind: 'connected'; id: number; title: string; username: string; live: boolean };

interface PresentationInfo {
  title: string;
  liveRun: unknown;
  source: { kind: string; name: string | null; syncedAt: string | null } | null;
}

export function TaskpaneApp() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const connect = async (id: number, token: string): Promise<State> => {
    setApiToken(token);
    try {
      const me = await api<{ presentationId: number; username: string }>('/api/addin/me');
      const pres = await api<PresentationInfo>(`/api/presentations/${me.presentationId}`);
      return { kind: 'connected', id: me.presentationId, title: pres.title, username: me.username, live: !!pres.liveRun };
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        storeToken(id, null);
        setApiToken(null);
        return { kind: 'pair', notice: 'Die Verbindung wurde getrennt. Bitte mit einem neuen Code verbinden.' };
      }
      if (err instanceof ApiError && err.status === 403) {
        setApiToken(null);
        return { kind: 'pair', notice: err.message };
      }
      throw err;
    }
  };

  useEffect(() => {
    void (async () => {
      const host = await officeHost();
      if (!host) return setState({ kind: 'outside' });
      const id = linkedPresentation();
      const token = id !== null ? storedToken(id) : null;
      if (id === null || !token) return setState({ kind: 'pair' });
      try {
        setState(await connect(id, token));
      } catch (err) {
        setState({ kind: 'pair', notice: errorMessage(err) });
      }
    })();
  }, []);

  return (
    <div className="taskpane stack">
      <header className="row taskpane-head">
        <BrandMark size={24} />
        <strong>TakePart</strong>
      </header>
      {state.kind === 'loading' && (
        <div className="row muted">
          <Spinner /> Verbinde mit PowerPoint …
        </div>
      )}
      {state.kind === 'outside' && <Outside />}
      {state.kind === 'pair' && <Pair notice={state.notice} onPaired={setState} connect={connect} />}
      {state.kind === 'connected' && (
        <Connected
          state={state}
          onDisconnected={(notice) => {
            storeToken(state.id, null);
            setApiToken(null);
            setState({ kind: 'pair', notice });
          }}
        />
      )}
    </div>
  );
}

function Outside() {
  return (
    <div className="stack">
      <h1 className="taskpane-title">Nur in PowerPoint</h1>
      <p className="muted small">
        Diese Seite ist der Seitenbereich des TakePart-Add-ins. Sie funktioniert nur in PowerPoint (Windows, Mac oder im Web). Wie du das
        Add-in installierst, zeigt der TakePart-Editor unter „Importieren → Mit PowerPoint verbinden“.
      </p>
      <a className="btn btn-ghost" href="/admin" target="_blank" rel="noreferrer">
        <ExternalLink /> TakePart öffnen
      </a>
    </div>
  );
}

function Pair({
  notice,
  onPaired,
  connect,
}: {
  notice?: string;
  onPaired: (state: State) => void;
  connect: (id: number, token: string) => Promise<State>;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = normalizePairingCode(code) !== null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ token: string; presentationId: number; title: string }>('/api/addin/pair', {
        body: { code, device: deviceLabel() },
      });
      storeToken(res.presentationId, res.token);
      await rememberPresentation(res.presentationId);
      onPaired(await connect(res.presentationId, res.token));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? 'Zu viele Versuche – bitte eine Minute warten.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h1 className="taskpane-title">Mit TakePart verbinden</h1>
      {notice && <div className="error-box">{notice}</div>}
      <ol className="taskpane-steps small">
        <li>
          Öffne die Präsentation in TakePart unter <strong>{location.host}</strong>.
        </li>
        <li>
          Wähle im Editor <strong>Importieren → Mit PowerPoint verbinden</strong> und gehe zum Code.
        </li>
        <li>Gib den Code hier ein. Er gilt {PAIRING_MINUTES} Minuten.</li>
      </ol>
      <label className="field">
        <span>Code</span>
        <input
          className="input code-input taskpane-code"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="ABCD-EFGH"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={12}
          autoFocus
          aria-describedby="pair-hint"
        />
      </label>
      <span id="pair-hint" className="small faint">
        Das Add-in darf danach nur diese eine Präsentation abgleichen – sonst nichts in deinem Konto.
      </span>
      {error && <div className="error-box">{error}</div>}
      <button className="btn btn-primary btn-large btn-block" disabled={!valid || busy}>
        {busy ? <Spinner /> : <Link2 />} Verbinden
      </button>
    </form>
  );
}

function Connected({
  state,
  onDisconnected,
}: {
  state: Extract<State, { kind: 'connected' }>;
  onDisconnected: (notice?: string) => void;
}) {
  const confirm = useConfirm();
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; pdf?: boolean } | null>(null);
  const [live, setLive] = useState(state.live);
  const busy = exporting || !!progress;

  const sync = async () => {
    if (busy) return;
    setError(null);
    setResult(null);
    setExporting(true);
    try {
      const { pptx, pdf } = await readPresentation();
      setExporting(false);
      const res = await syncWithPowerPoint(state.id, pdf, pptx, {
        onProgress: setProgress,
        confirmRemoval: (count, total) => confirmRemoval(confirm, 'PowerPoint', count, total),
      });
      setLive(false);
      setResult(syncSummary(res, 'file'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onDisconnected(err.message);
      if (err instanceof ApiError && err.status === 409 && err.message.includes('Durchführung')) setLive(true);
      setError(
        err instanceof OfficeFileError && err.format === 'pdf'
          ? { text: err.message, pdf: true }
          : err instanceof ApiError && err.status === 409 && err.message.includes('schon abgeglichen')
            ? { text: 'Jemand anderes hat gerade abgeglichen. Bitte das Ergebnis in TakePart prüfen und bei Bedarf erneut abgleichen.' }
            : { text: errorMessage(err) },
      );
    } finally {
      setExporting(false);
      setProgress(null);
    }
  };

  /** Durchführung beendet? (Der Seitenbereich bleibt oft lange offen) */
  const recheck = async () => {
    setError(null);
    try {
      const pres = await api<PresentationInfo>(`/api/presentations/${state.id}`);
      setLive(!!pres.liveRun);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onDisconnected(err.message);
      setError({ text: errorMessage(err) });
    }
  };

  const disconnect = async () => {
    const ok = await confirm({
      title: 'Verbindung trennen?',
      text: 'Die Folien in TakePart bleiben. Zum erneuten Abgleichen brauchst du einen neuen Code aus dem Editor.',
      confirmLabel: 'Trennen',
    });
    if (!ok) return;
    try {
      await api('/api/addin/me', { method: 'DELETE' });
    } catch {
      /* schon getrennt – lokal trotzdem vergessen */
    }
    storeToken(state.id, null);
    await rememberPresentation(null);
    onDisconnected();
  };

  return (
    <div className="stack">
      <div className="stack-s">
        <span className="row small taskpane-connected">
          <Check /> Verbunden
        </span>
        <h1 className="taskpane-title">{state.title || 'Ohne Titel'}</h1>
        <span className="small faint">
          {location.host} · {state.username}
        </span>
      </div>

      {live && (
        <div className="taskpane-note small row-between">
          <span>Gerade läuft eine Durchführung. Abgleichen geht erst danach wieder.</span>
          <button className="btn btn-ghost btn-small" onClick={() => void recheck()}>
            Erneut prüfen
          </button>
        </div>
      )}

      <button className="btn btn-primary btn-large btn-block" onClick={() => void sync()} disabled={busy || live}>
        {busy ? <Spinner /> : <RefreshCw />} Mit TakePart abgleichen
      </button>
      {exporting && <span className="small muted">Hole die Präsentation aus PowerPoint …</span>}
      {progress && <SyncProgressBar progress={progress} />}
      {result && (
        <p className="small taskpane-result" role="status">
          {result}
        </p>
      )}
      {error && (
        <div className="error-box">
          {error.text}
          {error.pdf && (
            <>
              {' '}
              Exportiere die Präsentation stattdessen selbst als PDF (Datei → Exportieren) und gleiche im TakePart-Editor unter „Importieren →
              Mit PowerPoint abgleichen …“ mit PPTX und PDF ab.
            </>
          )}
        </div>
      )}

      <p className="small faint">
        Übernimmt Folienbilder, Sprechernotizen und Animationen. Neue Folien erscheinen an der passenden Stelle, gelöschte verschwinden
        (außer mit Ergebnissen), unveränderte werden übersprungen. Vorher entsteht eine Version.
      </p>

      <div className="row taskpane-actions">
        <a className="btn btn-ghost btn-small" href={`/admin/p/${state.id}`} target="_blank" rel="noreferrer">
          <ExternalLink /> Im Editor öffnen
        </a>
        <button className="btn btn-ghost btn-small" onClick={() => void disconnect()} disabled={busy}>
          <Unlink /> Verbindung trennen
        </button>
      </div>
    </div>
  );
}
