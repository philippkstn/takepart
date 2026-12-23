import { isNavCommand, type DisplayView, type HostCommand } from '@slides/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { ACK_MS, openChannel, PING_MS, type ToControl, type ToDisplay } from './offlineChannel.ts';
import { allNotes, parseLocal } from './offlineStore.ts';

/**
 * Beamer-Seite des Offline-Modus: zeigt im Ausfall die Ansicht des Steuerpults im selben Browser,
 * danach wieder die eigene Live-Verbindung – aber erst, wenn deren Ansicht aktuell ist (sonst
 * sprünge der Beamer kurz auf die Folie von vor dem Ausfall).
 */
export function useOfflineDisplay(token: string, live: DisplayView | null, reconnect: () => void, onRun: (token: string) => void) {
  const runId = live?.run.id;
  // Ohne Server geöffnet: ohne Netz gestartet (Kennung in der Adresse) oder neu geladen – dann kennt der
  // Merkzettel des Steuerpults im selben Browser die Durchführung
  const run = useMemo(
    () => runId ?? (parseLocal(token) ? token : allNotes().find((n) => n.note.run?.displayToken === token && n.note.run.id)?.note.run?.id),
    [runId, token],
  );
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;
  const [bridge, setBridge] = useState<DisplayView | null>(null);
  /** Ab dieser Serverzeit gilt wieder die eigene Ansicht */
  const [release, setRelease] = useState<number | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  /** Zuletzt vom Steuerpult im selben Browser gehört (0 = noch nie) */
  const heard = useRef(0);
  const acks = useRef(new Map<string, () => void>());

  useEffect(() => {
    if (run === undefined) return;
    const ch = openChannel(run);
    channel.current = ch;
    if (!ch) return;
    const ping = () => {
      // Steuerpult geschlossen oder abgestürzt: zurück zur eigenen Verbindung
      if (Date.now() - heard.current > 3 * PING_MS) setBridge(null);
      ch.postMessage({ to: 'control', type: 'ping' } satisfies ToControl);
    };
    ch.onmessage = (e: MessageEvent<ToControl | ToDisplay>) => {
      const msg = e.data;
      if (msg.to !== 'display') return;
      heard.current = Date.now();
      if (msg.type === 'view') {
        setBridge(msg.view);
        setRelease(null);
      } else if (msg.type === 'live') setRelease(msg.serverTime);
      else if (msg.type === 'run') onRunRef.current(msg.displayToken);
      else acks.current.get(msg.id)?.();
    };
    ping();
    const timer = window.setInterval(ping, PING_MS);
    return () => {
      window.clearInterval(timer);
      ch.close();
      channel.current = null;
    };
  }, [run]);

  const current = !!live && release !== null && live.serverTime >= release;
  useEffect(() => {
    if (!bridge || release === null) return;
    if (current) {
      setBridge(null);
      return;
    }
    const timer = window.setTimeout(reconnect, 1000);
    return () => window.clearTimeout(timer);
  }, [bridge, release, current, reconnect]);

  const bridged = !!bridge && !current;
  /**
   * Tasten auf dem Beamer: Blättern übernimmt das Steuerpult im selben Browser, damit es im
   * Ausfall weitergeht; antwortet keines, geht der Befehl wie bisher direkt an den Server.
   */
  const send = useCallback(
    async (cmd: HostCommand): Promise<boolean> => {
      const ch = channel.current;
      // Ohne Steuerpult in diesem Browser nicht erst auf eine Antwort warten
      if (ch && Date.now() - heard.current < 3 * PING_MS && (bridged || isNavCommand(cmd))) {
        const id = crypto.randomUUID();
        const taken = await new Promise<boolean>((resolve) => {
          acks.current.set(id, () => resolve(true));
          window.setTimeout(() => resolve(false), ACK_MS);
          ch.postMessage({ to: 'control', type: 'command', id, at: Date.now(), cmd } satisfies ToControl);
        });
        acks.current.delete(id);
        if (taken) return true;
      }
      if (runId === undefined) return false;
      return api(`/api/runs/${runId}/command`, { body: cmd }).then(
        () => true,
        () => false,
      );
    },
    [runId, bridged],
  );

  return { view: bridged ? bridge : live, bridged, send };
}
