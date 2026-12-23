import type { DisplayView, HostCommand } from '@slides/shared';

/**
 * Direkter Draht zwischen Steuerpult und Beamer-Fenster im selben Browser (`BroadcastChannel`) –
 * trägt den Offline-Modus, wenn der Server nicht erreichbar ist. Auf anderen Geräten hört ihn niemand.
 */
export type ToDisplay =
  /** Offline: diese Ansicht zeigen statt der eigenen Live-Verbindung */
  | { to: 'display'; type: 'view'; view: DisplayView }
  /** Nicht (mehr) offline: eigene Live-Ansicht zeigen, sobald sie mindestens so neu ist */
  | { to: 'display'; type: 'live'; serverTime: number }
  /** Ohne Netz gestartet, jetzt gibt es die Durchführung auf dem Server: dorthin wechseln */
  | { to: 'display'; type: 'run'; displayToken: string }
  | { to: 'display'; type: 'ack'; id: string };
export type ToControl = { to: 'control'; type: 'ping' } | { to: 'control'; type: 'command'; id: string; at: number; cmd: HostCommand };

/** `run`: Kennung der Durchführung oder – ohne Netz gestartet – `localParam` (`lib/offlineStore.ts`) */
export function openChannel(run: number | string): BroadcastChannel | null {
  return 'BroadcastChannel' in window ? new BroadcastChannel(`takepart-run-${run}`) : null;
}

/** So lange wartet der Beamer auf das Steuerpult; ältere Befehle nimmt es nicht mehr an (sonst liefe einer doppelt) */
export const ACK_MS = 500;
export const PING_MS = 4000;
