import type { BatchSlide } from '@slides/shared';
import { Check, ExternalLink, RefreshCw, Unlink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { confirmRemoval, SyncProgressBar, syncSummary } from '../../components/admin/GoogleSource.tsx';
import { useConfirm } from '../../components/ConfirmDialog.tsx';
import { BrandMark, Spinner } from '../../components/ui.tsx';
import { api, ApiError, errorMessage, setApiToken } from '../../lib/api.ts';
import { syncWithGoogle, type SyncProgress } from '../../lib/sourceSync.ts';
import { InsertPanel, insertLiveSlides, loadDeck, PlaceholderPanel, useSelectedSlide, type DeckData } from '../LiveSlides.tsx';
import { storedToken, storeToken } from '../office.ts';
import { Pair } from '../TaskpaneApp.tsx';
import { callGoogle, inSidebar } from './bridge.ts';
import { googleHost } from './googleHost.ts';

/**
 * Seitenleiste in Google Slides (über das Apps Script aus `lib/googleScript.ts`): mit dem Code
 * aus dem Editor verbinden, abgleichen (wie „Jetzt abgleichen“ im Editor – Google liefert die
 * Dateien über den Server) und TakePart-Folien als Platzhalter einfügen und einstellen.
 */

type State =
  | { kind: 'loading' }
  | { kind: 'outside' }
  | { kind: 'pair'; notice?: string }
  | { kind: 'connected'; id: number; title: string; username: string; fresh?: boolean };

/** Google übernimmt neue Folien nicht sofort in den Export – kurz warten, dann abgleichen */
const EXPORT_DELAY_MS = 3000;

export function GoogleSidebarApp() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [deckId, setDeckId] = useState<string | null>(null);

  const connect = async (id: number, token: string): Promise<State> => {
    setApiToken(token);
    try {
      const me = await api<{ presentationId: number; username: string }>('/api/addin/me');
      const pres = await api<{ title: string }>(`/api/presentations/${me.presentationId}`);
      return { kind: 'connected', id: me.presentationId, title: pres.title, username: me.username };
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
    if (!inSidebar()) return setState({ kind: 'outside' });
    void (async () => {
      try {
        const info = await callGoogle<{ id: string }>('takepartInfo', [], 20_000);
        setDeckId(info.id);
        const link = await callGoogle<{ origin?: string; id?: number } | null>('takepartGetLink');
        const id = link?.origin === location.origin && Number.isInteger(link.id) ? link.id! : null;
        const token = id !== null ? storedToken(id) : null;
        if (id === null || !token) return setState({ kind: 'pair' });
        setState(await connect(id, token));
      } catch (err) {
        setState({ kind: 'pair', notice: errorMessage(err) });
      }
    })();
  }, []);

  const remember = async (id: number | null) => {
    await callGoogle('takepartSetLink', [id === null ? null : { origin: location.origin, id }]).catch(() => undefined);
  };

  return (
    <div className="taskpane stack">
      <header className="row taskpane-head">
        <BrandMark size={24} />
        <strong>TakePart</strong>
      </header>
      {state.kind === 'loading' && (
        <div className="row muted">
          <Spinner /> Verbinde mit Google Slides …
        </div>
      )}
      {state.kind === 'outside' && (
        <div className="stack">
          <h1 className="taskpane-title">Nur in Google Slides</h1>
          <p className="muted small">
            Diese Seite läuft in der TakePart-Seitenleiste von Google Slides. Einrichten: im Editor unter „Importieren →
            Google-Slides-Seitenleiste einrichten“.
          </p>
        </div>
      )}
      {state.kind === 'pair' && (
        <Pair<State>
          notice={state.notice}
          onPaired={setState}
          connect={connect}
          device={() => 'Google Slides'}
          remember={(id) => remember(id)}
          where="Importieren → Google-Slides-Seitenleiste einrichten"
        />
      )}
      {state.kind === 'connected' && deckId && (
        <Connected
          state={state}
          deckId={deckId}
          onDisconnected={(notice) => {
            storeToken(state.id, null);
            setApiToken(null);
            void remember(null);
            setState({ kind: 'pair', notice });
          }}
        />
      )}
    </div>
  );
}

function Connected({
  state,
  deckId,
  onDisconnected,
}: {
  state: Extract<State, { kind: 'connected' }>;
  deckId: string;
  onDisconnected: (notice?: string) => void;
}) {
  const confirm = useConfirm();
  const [tab, setTab] = useState<'send' | 'insert' | 'edit'>('send');
  const [deck, setDeck] = useState<DeckData | null>(null);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [inserting, setInserting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const busy = inserting || !!progress;
  /** Eingefügte Folien kommen nur über den Abgleich mit genau dieser Google-Präsentation an ihre Stelle */
  const linkedHere = deck?.source?.kind === 'google' && !!deck.source.url?.includes(deckId);

  const reloadDeck = async () => {
    try {
      const data = await loadDeck(state.id);
      setDeck(data);
      setLive(!!data.liveRun);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onDisconnected(err.message);
    }
  };
  useEffect(() => {
    void reloadDeck();
  }, [state.id]);

  const selected = useSelectedSlide(googleHost, true);
  const selectedKey = selected?.ref ? `${selected.ref.presentationId}:${selected.ref.slideId}` : null;
  useEffect(() => {
    if (selectedKey) {
      setTab('edit');
      void reloadDeck();
    }
  }, [selectedKey]);

  const sync = async (note?: string) => {
    setError(null);
    try {
      const res = await syncWithGoogle(state.id, deckId, {
        onProgress: setProgress,
        confirmRemoval: (count, total) => confirmRemoval(confirm, 'Google Slides', count, total),
      });
      const summary = syncSummary(res, 'google', true);
      setResult(note ? `${note} ${summary}` : summary);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onDisconnected(err.message);
      setError(
        err instanceof ApiError && err.status === 409 && err.message.includes('schon abgeglichen')
          ? 'Jemand anderes hat gerade abgeglichen. Bitte das Ergebnis in TakePart prüfen und bei Bedarf erneut abgleichen.'
          : errorMessage(err),
      );
    } finally {
      setProgress(null);
      void reloadDeck();
    }
  };

  // Direkt nach dem Verbinden einmal abgleichen
  useEffect(() => {
    if (state.fresh) void sync();
  }, [state.fresh]);

  const insert = async (batch: BatchSlide[]) => {
    if (busy) return;
    setInserting(true);
    setError(null);
    setResult(null);
    let note: string | null = null;
    try {
      const { count } = await insertLiveSlides(state.id, googleHost, batch);
      note = `${count === 1 ? 'Folie' : `${count} Folien`} eingefügt.`;
      setResult(note);
      setTab('edit');
      await new Promise((resolve) => window.setTimeout(resolve, EXPORT_DELAY_MS));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onDisconnected(err.message);
      setError(errorMessage(err));
    } finally {
      setInserting(false);
    }
    if (note) await sync(note);
  };

  const disconnect = async () => {
    const ok = await confirm({
      title: 'Verbindung trennen?',
      text: 'Die Folien in TakePart bleiben. Zum erneuten Verbinden brauchst du einen neuen Code aus dem Editor.',
      confirmLabel: 'Trennen',
    });
    if (!ok) return;
    try {
      await api('/api/addin/me', { method: 'DELETE' });
    } catch {
      /* schon getrennt – lokal trotzdem vergessen */
    }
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

      {live && <div className="taskpane-note small">Gerade läuft eine Durchführung. Abgleichen und Einfügen gehen erst danach wieder.</div>}

      <div className="segmented taskpane-tabs" role="tablist" aria-label="Bereich">
        {(
          [
            ['send', 'Abgleichen'],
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
      {progress && <SyncProgressBar progress={progress} send />}
      {result && (
        <p className="small taskpane-result" role="status">
          {result}
        </p>
      )}
      {error && <div className="error-box">{error}</div>}

      {tab === 'send' && (
        <>
          <button className="btn btn-primary btn-large btn-block" onClick={() => void sync()} disabled={busy || live}>
            {busy ? <Spinner /> : <RefreshCw />} Jetzt abgleichen
          </button>
          <p className="small faint">Holt Folien, Notizen und eingefügte TakePart-Folien in die verknüpfte TakePart-Präsentation.</p>
        </>
      )}
      {tab === 'insert' && (
        <InsertPanel
          slides={deck?.slides ?? []}
          disabled={busy || live || !deck}
          unsupported={
            live
              ? 'Während einer Durchführung lassen sich keine Folien einfügen.'
              : deck && !linkedHere
                ? 'Zum Einfügen muss die TakePart-Präsentation mit dieser Google-Präsentation verknüpft sein: im TakePart-Editor unter „Importieren → Google Slides“ ihren Freigabelink eintragen.'
                : null
          }
          onInsert={(batch) => void insert(batch)}
        />
      )}
      {tab === 'edit' && (
        <PlaceholderPanel presentationId={state.id} host={googleHost} selected={selected} deck={deck} reload={reloadDeck} />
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
