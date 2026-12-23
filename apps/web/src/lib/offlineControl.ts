import {
  countdownStatus,
  isNavCommand,
  navDeckOf,
  navigate,
  offlineView,
  OfflinePath,
  type HostCommand,
  type HostView,
  type NavCommand,
  type OfflineDeck,
  type OfflineNote,
} from '@slides/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, editClientId, errorMessage, isUndeliverable } from './api.ts';
import { ACK_MS, openChannel, PING_MS, type ToControl, type ToDisplay } from './offlineChannel.ts';
import { dropNote, keepImage, localParam, openStored, packImages, parseLocal, savePack, sparingData, writeNote } from './offlineStore.ts';

/** So lange darf ein Blätterbefehl ohne Antwort bleiben, dann geht es offline weiter */
const NAV_TIMEOUT_MS = 2500;
const RESUME_TIMEOUT_MS = 4000;
const CREATE_TIMEOUT_MS = 10_000;
const RETRY_MS = 2000;
/** So lange wartet ein neu geladenes Steuerpult auf den Server, dann öffnet es den gespeicherten Stand */
const COLD_START_MS = 4000;
/** Daten sparen, langsames Netz, Handy: nur die nächsten Bilder */
const SPARE_IMAGES = 30;
const DECK_REFRESH_MS = 5 * 60_000;

/** Laufende Nummer der Blätterbefehle dieses Tabs (`isLate` in shared) */
let counter = 0;
const stamp = () => ({ tab: editClientId, n: ++counter });

interface Session {
  path: OfflinePath;
  blank: HostView['blank'];
  /** Abgelaufener Countdown, den ein Folienwechsel weggeräumt hat (wie auf dem Server) */
  countdownOver: boolean;
  /** Zählt lokale Befehle; bestätigt ist die Übernahme erst, wenn seit dem Senden keiner dazukam */
  rev: number;
  acked: { rev: number; n: number } | null;
}

/** Warum es trotz Server lokal weitergeht */
export type Blocked =
  /** Es läuft schon eine andere Durchführung dieser Präsentation – übernehmen nur auf Klick */
  | { kind: 'busy'; runId: number }
  /** Anmeldung abgelaufen */
  | { kind: 'login' }
  | { kind: 'error'; message: string };

/**
 * Steuerpult mit Offline-Modus (Regeln in shared `offline.ts`). Offline beginnt erst, wenn ein
 * Blätterbefehl den Server nicht erreicht – ein kurzer Abbruch der Live-Verbindung (z. B. beim
 * Deployment) ändert nichts – oder wenn das Steuerpult schon ohne Server geöffnet wurde (`openStored`:
 * ohne Netz gestartet oder im Ausfall neu geladen). Offline endet erst, wenn der Server die Position
 * übernommen hat *und* seine Ansicht hier angekommen ist; bis dahin zeigen Steuerpult und Beamer die lokale.
 */
export function useOfflineControl({
  param,
  live,
  offset,
  ended,
  reconnect,
  onError,
  onRun,
}: {
  /** Kennung aus der Adresse: Durchführung oder `localParam` (ohne Netz gestartet) */
  param: string;
  live: HostView | null;
  /** Serverzeit minus Browserzeit */
  offset: number;
  ended: boolean;
  reconnect: () => void;
  onError: (message: string) => void;
  /** Ohne Netz gestartet, jetzt auf dem Server angelegt */
  onRun: (runId: number) => void;
}) {
  const local = parseLocal(param) !== null;
  const [, setTick] = useState(0);
  const render = useCallback(() => setTick((t) => t + 1), []);
  const [loaded, setDeck] = useState<OfflineDeck | null>(null);
  /** Aus dem Browser geöffnet (Kaltstart); `missing` = dort nichts gespeichert */
  const [stored, setStored] = useState<{ view: HostView; deck: OfflineDeck; note: OfflineNote } | null>(null);
  const [missing, setMissing] = useState(false);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const deck = loaded ?? stored?.deck ?? null;
  /** Ansicht des Servers, bis dahin die gespeicherte */
  const base = live ?? stored?.view ?? null;
  /** Letzte Ansicht je Folie: ihre Ergebnisse bleiben offline stehen */
  const known = useRef(new Map<number, HostView>());
  const session = useRef<Session | null>(null);
  const resuming = useRef(false);
  const retry = useRef<number | undefined>(undefined);
  const latest = useRef({ live, base, offset, deck, stored, reconnect, onError, onRun });
  latest.current = { live, base, offset, deck, stored, reconnect, onError, onRun };
  /** Durchführung auf dem Server; `null`, solange es sie dort nicht gibt */
  const runId = useRef<number | null>(null);
  if (!local) runId.current = Number(param);

  const finish = useCallback(() => {
    session.current = null;
    window.clearTimeout(retry.current);
    setBlocked(null);
    render();
  }, [render]);

  /** Übernahme bestätigt und die passende Ansicht da? Dann zurück zum Normalbetrieb. */
  const settle = useCallback(() => {
    const s = session.current;
    const resumed = latest.current.live?.state.resumed;
    if (s?.acked && s.acked.rev === s.rev && resumed?.tab === editClientId && resumed.n >= s.acked.n) finish();
  }, [finish]);

  /** Ohne Netz gestartet: die Durchführung jetzt anlegen, mit der Folie und dem Zeitpunkt des Starts */
  const create = useCallback(async (s: Session): Promise<boolean> => {
    const note = latest.current.stored?.note;
    if (!note) return false;
    const run = await api<{ id: number; slideId: number | null; own: boolean }>(`/api/presentations/${note.presentationId}/runs`, {
      body: {
        rehearsal: note.rehearsal,
        slideId: s.path.seen[0]?.slideId ?? undefined,
        key: note.key,
        ago: Math.min(86_400, Math.max(0, Math.round((Date.now() - note.startedAt) / 1000))),
      },
      timeout: CREATE_TIMEOUT_MS,
    });
    if (!run.own) {
      setBlocked({ kind: 'busy', runId: run.id });
      return false;
    }
    s.path.remember({ slideId: run.slideId, build: 0 });
    runId.current = run.id;
    dropNote(localParam(note.presentationId, note.rehearsal));
    latest.current.onRun(run.id);
    return true;
  }, []);

  const resume = useCallback(async () => {
    const s = session.current;
    if (!s || resuming.current) return;
    window.clearTimeout(retry.current);
    if (s.path.at.slideId === null) return;
    resuming.current = true;
    let wait = RETRY_MS;
    try {
      if (runId.current === null && !(await create(s))) return;
      const { rev } = s;
      const sent = stamp();
      const body = { action: 'resume', slideId: s.path.at.slideId, build: s.path.at.build, blank: s.blank, seen: s.path.seen, sent };
      await api(`/api/runs/${runId.current}/command`, { body, timeout: RESUME_TIMEOUT_MS });
      setBlocked(null);
      s.acked = { rev, n: sent.n };
      settle();
      // Währenddessen weitergeblättert: gleich noch einmal
      if (s.rev !== rev) wait = 0;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        // Mitten im Vortrag nicht zur Anmeldung springen – in einem anderen Tab angemeldet geht es weiter
        setBlocked({ kind: 'login' });
        wait = 10_000;
      } else if (!isUndeliverable(err)) {
        if (runId.current === null) {
          setBlocked({ kind: 'error', message: errorMessage(err) });
          return;
        }
        // Vom Server abgelehnt (beendet, Folie gelöscht): sein Stand gilt
        latest.current.onError(errorMessage(err));
        finish();
        latest.current.reconnect();
      }
    } finally {
      resuming.current = false;
    }
    if (session.current !== s) return;
    retry.current = window.setTimeout(() => {
      if (session.current !== s) return;
      // Übernommen, aber keine Ansicht: Die Live-Verbindung ist tot, ohne dass der Browser es weiß
      if (s.acked?.rev === s.rev) {
        latest.current.reconnect();
        retry.current = window.setTimeout(() => void resume(), RESUME_TIMEOUT_MS);
      } else void resume();
    }, wait);
  }, [create, settle, finish]);

  /** „Dort weitermachen“: die schon laufende Durchführung auf die gezeigte Folie holen */
  const takeOver = useCallback(async () => {
    const s = session.current;
    const note = latest.current.stored?.note;
    if (!s || !note || blocked?.kind !== 'busy') return;
    const at = s.path.at;
    try {
      await api(`/api/runs/${blocked.runId}/command`, { body: { action: 'goto', slideId: at.slideId }, timeout: RESUME_TIMEOUT_MS });
    } catch (err) {
      latest.current.onError(errorMessage(err));
      return;
    }
    s.path.remember({ slideId: at.slideId, build: 0 });
    runId.current = blocked.runId;
    dropNote(localParam(note.presentationId, note.rehearsal));
    setBlocked(null);
    latest.current.onRun(blocked.runId);
    void resume();
  }, [blocked, resume]);

  // Ohne Netz gestartet: sofort aus dem Browser. Sonst nur, wenn der Server sich nicht meldet (neu geladen im Ausfall)
  const waiting = !live && !stored;
  useEffect(() => {
    if (!waiting || ended) return;
    let stopped = false;
    const timer = window.setTimeout(
      () =>
        void openStored(param).then((open) => {
          if (stopped) return;
          if (!open) {
            setMissing(true);
            return;
          }
          session.current = {
            path: new OfflinePath(open.at, open.seen),
            blank: open.note.blank,
            countdownOver: false,
            rev: 1,
            acked: null,
          };
          setStored({ view: open.view, deck: open.pack.deck, note: open.note });
        }),
      local ? 0 : COLD_START_MS,
    );
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [waiting, ended, param, local]);
  // Aus dem Browser geöffnet: gleich versuchen, den Server zu erreichen (danach alle 2 s)
  useEffect(() => {
    if (stored) void resume();
  }, [stored, resume]);

  const applyLocal = useCallback(
    (cmd: NavCommand): boolean => {
      const { base: live, deck } = latest.current;
      if (!live || !deck) return false;
      const s = (session.current ??= {
        path: new OfflinePath({ slideId: live.slide?.id ?? null, build: live.slide ? (live.state.build?.[live.slide.id] ?? 0) : 0 }),
        blank: live.blank,
        countdownOver: false,
        rev: 0,
        acked: null,
      });
      if (cmd.action === 'blank') s.blank = cmd.mode;
      else {
        const at = navigate(s.path.at, cmd, navDeckOf(deck));
        if (at && at.slideId !== s.path.at.slideId && live.countdown)
          s.countdownOver ||= countdownStatus(live.countdown, Date.now() + latest.current.offset).done;
        if (at) s.path.visit(at);
        s.blank = null;
      }
      s.rev++;
      render();
      // Server schon wieder da (nur die Ansicht fehlt noch) oder erster Befehl: sofort versuchen
      if (s.rev === 1 || s.acked) void resume();
      return true;
    },
    [render, resume],
  );

  const send = useCallback(
    async (cmd: HostCommand): Promise<boolean> => {
      if (session.current) {
        if (isNavCommand(cmd)) return applyLocal(cmd);
        latest.current.onError('Ohne Verbindung geht nur Blättern und Schwarz-/Weißbild');
        return false;
      }
      const path = `/api/runs/${runId.current}/command`;
      if (!isNavCommand(cmd)) {
        try {
          await api(path, { body: cmd });
          return true;
        } catch (err) {
          latest.current.onError(errorMessage(err));
          return false;
        }
      }
      const sent = stamp();
      /** Zeigt die Live-Ansicht schon, dass der Server diesen Befehl ausgeführt hat? */
      const arrived = () => {
        const nav = latest.current.live?.state.nav;
        return nav?.tab === sent.tab && nav.n >= sent.n;
      };
      try {
        await api(path, { body: { ...cmd, sent }, timeout: NAV_TIMEOUT_MS });
        // Befehl angekommen, aber keine Ansicht: tote Live-Verbindung nicht erst nach Minuten bemerken
        window.setTimeout(() => {
          if (!session.current && !arrived()) latest.current.reconnect();
        }, NAV_TIMEOUT_MS);
        return true;
      } catch (err) {
        if (isUndeliverable(err)) {
          if (arrived() || applyLocal(cmd)) return true;
        }
        latest.current.onError(errorMessage(err));
        return false;
      }
    },
    [applyLocal],
  );

  // Neue Ansicht vom Server
  useEffect(() => {
    if (!live) return;
    if (live.slide) known.current.set(live.slide.id, live);
    settle();
  }, [live, settle]);
  useEffect(() => {
    if (ended && session.current) finish();
  }, [ended, finish]);
  useEffect(() => () => window.clearTimeout(retry.current), []);
  // Netz wieder da: nicht auf den nächsten Versuch warten
  useEffect(() => {
    const onOnline = () => void resume();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [resume]);

  /* ── Vorrat: Folien und Bilder ── */
  const deckKey =
    live && !ended
      ? JSON.stringify([live.display.anonymous, live.slides.map((s) => [s.id, s.type, s.headline, s.thumb, s.skipped])])
      : null;
  useEffect(() => {
    if (!deckKey) return;
    let timer: number | undefined;
    let stopped = false;
    const load = async () => {
      let next = DECK_REFRESH_MS;
      try {
        const next = await api<OfflineDeck>(`/api/runs/${param}/offline`);
        if (stopped) return;
        if (!session.current) setDeck(next);
      } catch {
        next = 15_000;
      }
      if (!stopped) timer = window.setTimeout(() => void load(), next);
    };
    timer = window.setTimeout(() => void load(), 1000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [deckKey, param]);
  // Die Präsentation auch ohne Durchführung speichern: damit lässt sich das Steuerpult im Ausfall neu laden
  const presentationId = live?.presentationId;
  useEffect(() => {
    if (!deckKey || presentationId === undefined) return;
    const timer = window.setTimeout(() => savePack(presentationId, true), 1000);
    return () => window.clearTimeout(timer);
  }, [deckKey, presentationId]);
  const images = useDeckImages(deck, base?.slideIndex ?? 0);

  const s = session.current;
  const view = useMemo(
    () =>
      s && base && deck
        ? offlineView(
            s.countdownOver ? { ...base, countdown: null } : base,
            known.current.get(s.path.at.slideId ?? -1),
            deck,
            s.path.at,
            s.blank,
            s.path.moved,
          )
        : live,
    // `s` ist veränderlich – `rev` zählt jede Änderung
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, base, deck, s, s?.rev],
  );
  const offline = !!s;

  /* ── Merkzettel: im Ausfall neu geladen geht es an derselben Stelle weiter ── */
  const at = s?.path.at ?? (live?.slide ? { slideId: live.slide.id, build: live.state.build?.[live.slide.id] ?? 0 } : null);
  const noteKey = JSON.stringify([param, at, s ? s.blank : live?.blank, s?.path.seen.length, live?.displayToken]);
  useEffect(() => {
    if (ended) {
      if (!local) dropNote(param);
      return;
    }
    // Eben auf dem Server angelegt, die Adresse wechselt gleich
    if (local && runId.current !== null) return;
    const from = live ?? null;
    const old = latest.current.stored?.note;
    if (!at || (!from && !old)) return;
    // Gerade angelegt, die Ansicht des Servers kommt gleich
    if (!from && !local && !old?.run) return;
    writeNote(param, {
      presentationId: from?.presentationId ?? old!.presentationId,
      rehearsal: from?.rehearsal ?? old!.rehearsal,
      startedAt: from?.startedAt ?? old!.startedAt,
      key: old?.key ?? '',
      run: from ? { id: from.run.id, code: from.run.code, displayToken: from.displayToken } : old!.run,
      at,
      blank: (s ? s.blank : from?.blank) ?? null,
      seen: s ? s.path.seen : [at],
    });
    // Alles Wesentliche steckt in `noteKey`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteKey, ended]);

  /* ── Draht zum Beamer-Fenster ── */
  const [beamerHere, setBeamerHere] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  /** Ohne Netz gestartet: Der Beamer hört noch auf dem Kanal des Starts, bis er die Durchführung kennt */
  const origin = useRef<string | null>(null);
  if (local) origin.current = param;
  const first = useRef<BroadcastChannel | null>(null);
  const tell = useRef<() => void>(() => {});
  tell.current = () => {
    if (!view) return;
    const msg: ToDisplay = offline
      ? { to: 'display', type: 'view', view: view.display }
      : { to: 'display', type: 'live', serverTime: view.serverTime };
    channel.current?.postMessage(msg);
    if (first.current) {
      first.current.postMessage(msg);
      const token = latest.current.live?.displayToken;
      if (token) first.current.postMessage({ to: 'display', type: 'run', displayToken: token } satisfies ToDisplay);
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const ch = openChannel(param);
    channel.current = ch;
    if (!ch) return;
    const start = origin.current && origin.current !== param ? openChannel(origin.current) : null;
    first.current = start;
    // Mehrere Steuerpulte im selben Browser: nur das zuletzt benutzte spricht mit dem Beamer
    let leader = !('locks' in navigator);
    let release = () => {};
    let closed = false;
    const lead = () => {
      if (leader || closed || !('locks' in navigator)) return;
      leader = true;
      navigator.locks
        .request(`takepart-run-${param}`, { steal: true }, () => new Promise<void>((resolve) => (release = resolve)))
        .catch(() => {
          leader = false;
        });
    };
    lead();
    window.addEventListener('focus', lead);
    let lost: number | undefined;
    const receive = (from: BroadcastChannel) => (e: MessageEvent<ToControl | ToDisplay>) => {
      const msg = e.data;
      if (msg.to !== 'control') return;
      if (msg.type === 'ping') {
        setBeamerHere(true);
        window.clearTimeout(lost);
        // Verdeckte Fenster melden sich nur einmal je Minute
        lost = window.setTimeout(() => setBeamerHere(false), 70_000 + PING_MS);
        if (leader) tell.current();
      } else if (leader && Date.now() - msg.at < ACK_MS - 100) {
        from.postMessage({ to: 'display', type: 'ack', id: msg.id } satisfies ToDisplay);
        void sendRef.current(msg.cmd);
      }
    };
    ch.onmessage = receive(ch);
    if (start) start.onmessage = receive(start);
    return () => {
      closed = true;
      window.removeEventListener('focus', lead);
      window.clearTimeout(lost);
      release();
      ch.close();
      start?.close();
      channel.current = null;
      first.current = null;
    };
  }, [param]);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (offline || wasOffline.current || first.current) tell.current();
    wasOffline.current = offline;
  }, [offline, view]);

  return { view, offline, send, images: deck ? images : null, beamerHere, blocked, takeOver, missing: missing && !base };
}

/**
 * Lädt nacheinander alle Folienbilder in den Browser-Cache (sie ändern sich nie, `immutable`) –
 * ab der gezeigten Folie nach vorn, dann der Rest. Das Beamer-Fenster im selben Browser nutzt denselben Cache.
 */
function useDeckImages(deck: OfflineDeck | null, index: number): { done: number; total: number } {
  const loaded = useRef(new Set<string>());
  const [done, setDone] = useState(0);
  const start = useRef(index);
  start.current = index;
  const urls = useMemo(() => {
    if (!deck) return [];
    const from = Math.max(0, start.current);
    const all = packImages({ deck: { slides: [...deck.slides.slice(from), ...deck.slides.slice(0, from).reverse()] } });
    return sparingData() ? all.slice(0, SPARE_IMAGES) : all;
  }, [deck]);
  useEffect(() => {
    let stopped = false;
    const count = () => setDone(urls.filter((u) => loaded.current.has(u)).length);
    count();
    void (async () => {
      for (let round = 0; round < 5 && !stopped; round++) {
        const open = urls.filter((u) => !loaded.current.has(u));
        if (open.length === 0) return;
        if (round > 0) await new Promise((r) => setTimeout(r, 20_000));
        for (const url of open) {
          if (stopped) return;
          // kein Netz oder Server ausgelastet: nächste Runde
          if (await keepImage(url)) loaded.current.add(url);
          if (!stopped) count();
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [urls]);
  return { done, total: urls.length };
}
