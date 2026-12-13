/**
 * Brücke zur Google-Slides-Seitenleiste: Diese Seite läuft als iframe in der HtmlService-
 * Seitenleiste des Apps Scripts (`lib/googleScript.ts`). Die Seitenleiste reicht Aufrufe per
 * `google.script.run` an das Script weiter und schickt das Ergebnis zurück. Nur Funktionen aus
 * der festen Liste des Scripts, nur Antworten des umgebenden Fensters (Google).
 */

export type GoogleCall = 'takepartInfo' | 'takepartGetLink' | 'takepartSetLink' | 'takepartSelected' | 'takepartInsert' | 'takepartUpdate';

interface Reply {
  takepart: 1;
  id: number;
  result?: unknown;
  error?: string;
}

const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: number }>();
let next = 1;

/** Antworten kommen nur vom umgebenden Fenster und nur von Google (HtmlService) */
const fromGoogle = (origin: string) => /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.googleusercontent\.com$/.test(origin);

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (event: MessageEvent<Reply>) => {
    if (event.source !== window.parent || !fromGoogle(event.origin)) return;
    const data = event.data;
    if (!data || data.takepart !== 1 || typeof data.id !== 'number') return;
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    window.clearTimeout(call.timer);
    if (data.error !== undefined) call.reject(new Error(data.error || 'Google Slides hat den Aufruf abgelehnt'));
    else call.resolve(data.result);
  });
}

/** Läuft die Seite in der Seitenleiste (eingebettet)? */
export const inSidebar = () => window.parent !== window;

export function callGoogle<T>(fn: GoogleCall, args: unknown[] = [], timeout = 60_000): Promise<T> {
  listen();
  if (!inSidebar()) return Promise.reject(new Error('Nur in der TakePart-Seitenleiste von Google Slides'));
  const id = next++;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error('Google Slides antwortet nicht – bitte die Seitenleiste neu öffnen'));
    }, timeout);
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    // Ziel unbekannt (Unterdomain der Seitenleiste wechselt); eingebettet werden darf die Seite nur von Google (CSP)
    window.parent.postMessage({ takepart: 1, id, fn, args }, '*');
  });
}
