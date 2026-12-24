import { normalizePairingCode, type AddinProgress, type BatchSlide } from '@slides/shared';
import { Check, ExternalLink, Link2, Send, Unlink } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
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
  onDocumentActivity,
  readPresentation,
  readSlides,
  rememberPresentation,
  storedToken,
  storeToken,
} from './office.ts';
import { InsertPanel, insertLiveSlides, loadDeck, PlaceholderPanel, useSelectedSlide, type DeckData } from './LiveSlides.tsx';
import { powerpointHost } from './powerpointHost.ts';

/**
 * Seitenbereich des PowerPoint-Add-ins: mit dem Code aus dem Editor verbinden, dann
 * die geöffnete Präsentation per Knopfdruck abgleichen – derselbe Kern wie der
 * Datei-Abgleich im Editor (`syncWithPowerPoint`), nur holt PowerPoint PPTX und PDF.
 */

/** Schalter „Änderungen automatisch schicken“ (je Gerät, Standard an) */
const AUTO_KEY = 'takepart-auto-send';
/** Abstand der Prüfungen – geschickt wird nach zwei gleichen Ständen, also nach 15–30 s Ruhe */
const CHECK_MS = 15_000;

type State =
  | { kind: 'loading' }
  | { kind: 'outside' }
  | { kind: 'pair'; notice?: string }
  /** `fresh`: gerade verbunden – dann gleich die Präsentation schicken */
  | { kind: 'connected'; id: number; title: string; username: string; live: boolean; fresh?: boolean };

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
        Diese Seite läuft nur im TakePart-Add-in in PowerPoint. Einrichten: im Editor unter „Importieren → PowerPoint-Add-in verbinden“.
      </p>
      <a className="btn btn-ghost" href="/admin" target="_blank" rel="noreferrer">
        <ExternalLink /> TakePart öffnen
      </a>
    </div>
  );
}

/** Mit dem Code aus dem Editor verbinden – auch in der Google-Slides-Seitenleiste */
export function Pair<S extends { kind: string }>({
  notice,
  onPaired,
  connect,
  device = deviceLabel,
  remember = rememberPresentation,
  where = 'Importieren → PowerPoint-Add-in verbinden',
}: {
  notice?: string;
  onPaired: (state: S) => void;
  connect: (id: number, token: string) => Promise<S>;
  device?: () => string;
  /** Verbundene Präsentation im Dokument merken (nie das Token) */
  remember?: (id: number) => Promise<void>;
  /** Wo es im Editor den Code gibt */
  where?: string;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = normalizePairingCode(code) !== null;

  const pair = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ token: string; presentationId: number; title: string }>('/api/addin/pair', {
        body: { code, device: device() },
      });
      storeToken(res.presentationId, res.token);
      await remember(res.presentationId);
      const next = await connect(res.presentationId, res.token);
      onPaired(next.kind === 'connected' ? ({ ...next, fresh: true } as S) : next);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? 'Zu viele Versuche – bitte eine Minute warten.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void pair();
  };

  // Eingefügter oder fertig getippter Code: gleich verbinden – je Code nur einmal (sonst Schleife bei Fehlern)
  const tried = useRef<string | null>(null);
  const normalized = normalizePairingCode(code);
  useEffect(() => {
    if (normalized && tried.current !== normalized && !busy) {
      tried.current = normalized;
      void pair();
    }
  }, [normalized]);

  return (
    <form className="stack" onSubmit={submit}>
      <h1 className="taskpane-title">Mit TakePart verbinden</h1>
      {notice && <div className="error-box">{notice}</div>}
      <p className="small muted">
        Code aus dem TakePart-Editor einfügen (<strong>{where}</strong>).
      </p>
      <label className="field">
        <span className="visually-hidden">Code</span>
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
        />
      </label>
      {error && <div className="error-box">{error}</div>}
      <button className="btn btn-primary btn-large btn-block" disabled={!valid || busy}>
        {busy ? <Spinner /> : <Link2 />} Verbinden
      </button>
    </form>
  );
}

function Connected({ state, onDisconnected }: { state: Extract<State, { kind: 'connected' }>; onDisconnected: (notice?: string) => void }) {
  const confirm = useConfirm();
  const [exporting, setExporting] = useState(false);
  /** Ersatzweg ohne PDF: Folie für Folie aus PowerPoint */
  const [rendering, setRendering] = useState<{ done: number; total: number } | null>(null);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; pdf?: boolean } | null>(null);
  const [live, setLive] = useState(state.live);
  const [inserting, setInserting] = useState(false);
  const busy = exporting || !!progress || inserting;
  /** Für Abfragen aus Zeitgebern (der Zustand dort wäre veraltet) */
  const busyRef = useRef(false);

  // TakePart-Folien einfügen und einstellen (Platzhalter in PowerPoint)
  const [tab, setTab] = useState<'send' | 'insert' | 'edit'>('send');
  const [deck, setDeck] = useState<DeckData | null>(null);
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const reloadDeck = async () => {
    try {
      setDeck(await loadDeck(state.id));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onDisconnected(err.message);
    }
  };
  useEffect(() => {
    void reloadDeck();
    void powerpointHost.insertSupport().then(setUnsupported);
  }, [state.id]);
  const selected = useSelectedSlide(powerpointHost, true);
  // Platzhalter ausgewählt: gleich seine Einstellungen zeigen
  const selectedKey = selected?.ref ? `${selected.ref.presentationId}:${selected.ref.slideId}` : null;
  useEffect(() => {
    if (selectedKey) {
      setTab('edit');
      void reloadDeck();
    }
  }, [selectedKey]);

  // Änderungen automatisch schicken: Schalter je Gerät, zuletzt geschickter Stand je Präsentation
  const [auto, setAuto] = useState(() => localStorage.getItem(AUTO_KEY) !== '0');
  /** Nach einem Fehler beim automatischen Schicken: aus, bis von Hand geschickt wird */
  const [paused, setPaused] = useState(false);
  const [pendingChange, setPendingChange] = useState(false);
  const sentKey = `takepart-sent:${state.id}`;
  const sentRef = useRef<string | null>(localStorage.getItem(sentKey));
  const pendingRef = useRef<string | null>(null);
  /** In PowerPoint wurde seit der letzten Prüfung gearbeitet (beim Öffnen einmal prüfen) */
  const activity = useRef(true);
  const checking = useRef(false);

  /** Stand an offene Editoren melden (Fortschrittsbalken dort) – Fehler dabei sind egal */
  const report = (progress: AddinProgress) => {
    void api(`/api/presentations/${state.id}/addin/progress`, { body: progress }).catch(() => undefined);
  };

  const sync = async (given?: { pptx: Blob; hashes: string[] }, automatic = false, note?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    if (!automatic) setPaused(false);
    setPendingChange(false);
    setError(null);
    setResult(null);
    setExporting(true);
    report({ step: 'prepare' });
    try {
      const { pptx, pdf, hashes } = await readPresentation((done, total) => {
        setRendering({ done, total });
        report({ step: 'prepare', done, total });
      }, given);
      setExporting(false);
      setRendering(null);
      const res = await syncWithPowerPoint(state.id, pdf, pptx, {
        onProgress: (p) => {
          setProgress(p);
          report(
            p.step === 'pages' ? { step: 'pages', done: p.done, total: p.total } : { step: p.step === 'saving' ? 'saving' : 'prepare' },
          );
        },
        confirmRemoval: (count, total) => confirmRemoval(confirm, 'PowerPoint', count, total),
      });
      setLive(false);
      void reloadDeck();
      sentRef.current = hashes.join(',');
      localStorage.setItem(sentKey, sentRef.current);
      const summary = syncSummary(res, 'file', true);
      const time = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      setResult(automatic ? `${summary} (automatisch, ${time})` : note ? `${note} ${summary}` : summary);
      report({ step: 'done', message: summary });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onDisconnected(err.message);
      if (err instanceof ApiError && err.status === 409 && err.message.includes('Durchführung')) setLive(true);
      const shown =
        err instanceof OfficeFileError && err.format === 'pdf'
          ? { text: err.message, pdf: true }
          : err instanceof ApiError && err.status === 409 && err.message.includes('schon abgeglichen')
            ? { text: 'Jemand anderes hat gerade geschickt. Bitte das Ergebnis in TakePart prüfen und bei Bedarf erneut schicken.' }
            : { text: errorMessage(err) };
      setError(shown);
      if (automatic) setPaused(true);
      report({ step: 'error', message: shown.text.slice(0, 500) });
    } finally {
      busyRef.current = false;
      setExporting(false);
      setRendering(null);
      setProgress(null);
    }
  };

  /**
   * TakePart-Folien anlegen, Platzhalter einfügen, dann schicken – solange ruht das automatische
   * Schicken (es sähe die Platzhalter sonst halb fertig).
   */
  const insert = async (batch: BatchSlide[]) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setInserting(true);
    setError(null);
    setResult(null);
    let note: string | null = null;
    try {
      const { count, placed } = await insertLiveSlides(state.id, powerpointHost, batch);
      note = `${count === 1 ? 'Folie' : `${count} Folien`} eingefügt${placed ? '' : ' – am Ende der Präsentation, bitte an die richtige Stelle ziehen'}.`;
      setResult(note);
      setTab('edit');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onDisconnected(err.message);
      setError({ text: errorMessage(err) });
    } finally {
      busyRef.current = false;
      setInserting(false);
    }
    // Gleich schicken: Erst dann steht die Folie in TakePart an der Stelle des Platzhalters
    if (note) await sync(undefined, false, note);
  };

  // Direkt nach dem Verbinden die Präsentation schicken – einmal (StrictMode ruft Effekte doppelt auf)
  const sent = useRef(false);
  useEffect(() => {
    if (state.fresh && !state.live && !sent.current) {
      sent.current = true;
      void sync();
    }
  }, [state.fresh, state.live]);

  /**
   * Prüft, ob sich Folien seit dem letzten Schicken geändert haben (nur nach Arbeit in PowerPoint).
   * Geschickt wird erst, wenn derselbe geänderte Stand bei der nächsten Prüfung noch gilt – mitten
   * im Tippen nicht. PowerPoint rendert dann nur die geänderten Folien neu.
   */
  const check = async () => {
    if (busyRef.current || checking.current || !activity.current) return;
    checking.current = true;
    activity.current = false;
    try {
      const slides = await readSlides();
      const fingerprint = slides.hashes.join(',');
      if (fingerprint === sentRef.current) {
        pendingRef.current = null;
        setPendingChange(false);
      } else if (fingerprint === pendingRef.current) {
        pendingRef.current = null;
        await sync(slides, true);
      } else {
        pendingRef.current = fingerprint;
        // Nächste Runde sicher prüfen, auch ohne weiteren Auswahlwechsel
        activity.current = true;
        setPendingChange(true);
      }
    } catch (err) {
      console.warn('Änderungen prüfen fehlgeschlagen', err);
    } finally {
      checking.current = false;
    }
  };
  const checkRef = useRef(check);
  checkRef.current = check;

  useEffect(() => {
    if (!auto || live || paused) return;
    const off = onDocumentActivity(() => {
      activity.current = true;
    });
    const timer = window.setInterval(() => void checkRef.current(), CHECK_MS);
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, [auto, live, paused]);

  const toggleAuto = (on: boolean) => {
    setAuto(on);
    setPaused(false);
    localStorage.setItem(AUTO_KEY, on ? '1' : '0');
    activity.current = true;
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
      text: 'Die Folien in TakePart bleiben. Zum erneuten Schicken brauchst du einen neuen Code aus dem Editor.',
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
          <span>Gerade läuft eine Durchführung. Schicken geht erst danach wieder.</span>
          <button className="btn btn-ghost btn-small" onClick={() => void recheck()}>
            Erneut prüfen
          </button>
        </div>
      )}

      <div className="segmented taskpane-tabs" role="tablist" aria-label="Bereich">
        {(
          [
            ['send', 'Schicken'],
            ['insert', 'Einfügen'],
            ['edit', 'Einstellen'],
          ] as const
        ).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} aria-pressed={tab === key} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {inserting && (
        <span className="row small muted">
          <Spinner /> Füge ein …
        </span>
      )}
      {exporting && (
        <span className="small muted">
          {rendering ? `Bereite Folie ${rendering.done + 1} von ${rendering.total} vor …` : 'Bereite die Präsentation vor …'}
        </span>
      )}
      {progress && <SyncProgressBar progress={progress} send />}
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
              Exportiere die Präsentation stattdessen selbst als PDF (Datei → Exportieren) und wähle beides – PowerPoint-Datei und PDF – im
              TakePart-Editor unter „Importieren“ im PowerPoint-Eintrag.
            </>
          )}
        </div>
      )}

      {tab === 'insert' && (
        <InsertPanel
          slides={deck?.slides ?? []}
          disabled={busy || live || !deck}
          unsupported={live ? 'Während einer Durchführung lassen sich keine Folien einfügen.' : unsupported}
          onInsert={(batch) => void insert(batch)}
        />
      )}
      {tab === 'edit' && (
        <PlaceholderPanel presentationId={state.id} host={powerpointHost} selected={selected} deck={deck} reload={reloadDeck} />
      )}

      {tab === 'send' && (
        <button className="btn btn-primary btn-large btn-block" onClick={() => void sync()} disabled={busy || live}>
          {busy ? <Spinner /> : <Send />} An TakePart schicken
        </button>
      )}

      {tab === 'send' && (
        <>
          <label className="switch small">
            <input type="checkbox" checked={auto} onChange={(e) => toggleAuto(e.target.checked)} />
            Änderungen automatisch schicken
          </label>
          <p className="small faint">
            {!auto
              ? 'Nach jeder Änderung erneut schicken. Abstimmungen in TakePart bleiben erhalten.'
              : paused
                ? 'Automatisch angehalten – „An TakePart schicken“ startet es wieder.'
                : pendingChange
                  ? 'Änderung erkannt – wird gleich geschickt …'
                  : 'Erkennt Änderungen beim Arbeiten und schickt nur geänderte Folien. Abstimmungen in TakePart bleiben erhalten.'}
          </p>
        </>
      )}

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
