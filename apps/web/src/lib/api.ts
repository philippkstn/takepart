export class ApiError extends Error {
  status: number;
  /** Vollständige Antwort (z. B. aktueller Stand bei einem Konflikt, 409) */
  data: unknown;
  constructor(status: number, message: string, data: unknown = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/**
 * Kennung dieses Browser-Tabs fürs gemeinsame Bearbeiten: geht bei jedem Aufruf
 * mit, damit der Editor eigene Änderungen am Änderungshinweis erkennt.
 */
export const editClientId = (() => {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
})();

/**
 * Anmeldung per Token statt Cookie – nur im PowerPoint-Add-in (`setApiToken`). Dann geht
 * kein Cookie mit (`credentials: 'omit'`); der Server prüft ausschließlich das Token.
 */
let bearer: string | null = null;

export function setApiToken(token: string | null) {
  bearer = token;
}

/** Meldung, wenn eine Anfrage den Server gar nicht erreicht hat */
export const NO_CONNECTION = 'Keine Verbindung – bitte gleich noch einmal versuchen';

/** Meldung zu einem Fehler ohne eigenen Text (z. B. vom Proxy davor, der nur eine HTML-Seite schickt) */
export function statusMessage(status: number): string {
  if (status === 404) return 'Nicht gefunden';
  if (status === 413) return 'Die Daten sind zu groß';
  if (status === 429) return 'Zu viele Anfragen – bitte kurz warten und noch einmal versuchen';
  if (status >= 502) return 'Der Server ist gerade nicht erreichbar – bitte gleich noch einmal versuchen';
  if (status >= 500) return 'Da ist etwas schiefgegangen – bitte noch einmal versuchen';
  return `Das hat nicht geklappt (Fehler ${status})`;
}

/** Header und `credentials` für eigene `fetch`-Aufrufe an die API (Cookie oder Add-in-Token) */
export function authRequest(headers: Record<string, string> = {}): { headers: Record<string, string>; credentials: RequestCredentials } {
  return bearer
    ? { headers: { ...headers, Authorization: `Bearer ${bearer}` }, credentials: 'omit' }
    : { headers, credentials: 'same-origin' };
}

export async function api<T = unknown>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    participant?: string | null;
    /** Abbrechen nach ms (Meldung wie ohne Netz) */ timeout?: number;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.participant) headers['X-Participant'] = options.participant;
  else headers['X-Edit-Client'] = editClientId;
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
      ...(options.participant ? { headers, credentials: 'same-origin' as const } : authRequest(headers)),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.timeout ? AbortSignal.timeout(options.timeout) : undefined,
    });
  } catch {
    throw new ApiError(0, NO_CONNECTION);
  }
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const message = (data as { error?: string } | null)?.error ?? statusMessage(res.status);
    throw new ApiError(res.status, message, data);
  }
  return data as T;
}

/** Kam nicht beim Server an (kein Netz, Zeitgrenze) oder der Server startet gerade neu (52x: Cloudflare erreicht ihn nicht) */
export const isUndeliverable = (err: unknown) => err instanceof ApiError && (err.status === 0 || err.status >= 502);

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : 'Unbekannter Fehler');
