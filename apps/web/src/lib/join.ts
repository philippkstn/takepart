import { createContext } from 'react';
import { api, ApiError } from './api.ts';

/**
 * Beitritt per Code – gemeinsam für Startseite und Teilnahme-Seite. Das Token liegt
 * je Code im localStorage; wer schon beigetreten ist, bekommt mit demselben Token
 * keinen zweiten Teilnehmer-Eintrag. So kann die Startseite den Code vorab prüfen
 * (Fehler direkt unter dem Feld), und die Teilnahme-Seite tritt danach nur noch
 * mit dem gespeicherten Token bei.
 */
const storageKey = (code: string) => `slides:participant:${code}`;

export function readToken(code: string): string | undefined {
  try {
    return localStorage.getItem(storageKey(code)) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeToken(code: string, token: string) {
  try {
    localStorage.setItem(storageKey(code), token);
  } catch {
    /* privater Modus: Token gilt dann nur für diesen Tab */
  }
}

/** Beitreten (oder bestätigen) und das Token merken; wirft `ApiError` mit der Meldung des Servers. */
export async function joinRun(code: string): Promise<string> {
  const res = await joinWithRetry(code);
  writeToken(code, res.token);
  return res.token;
}

/**
 * Pausiert der Server den Beitritt kurz (gemeinsames Budget für falsche Codes erschöpft,
 * Antwort 429 mit `retryAfter`), wartet der Client von selbst und versucht es erneut.
 */
async function joinWithRetry(code: string, attempts = 6): Promise<{ token: string }> {
  for (let i = 1; ; i++) {
    try {
      return await api<{ token: string }>('/api/join', { body: { code, token: readToken(code) } });
    } catch (e) {
      const wait = e instanceof ApiError && e.status === 429 ? (e.data as { retryAfter?: unknown } | null)?.retryAfter : undefined;
      if (typeof wait !== 'number' || i >= attempts) throw e;
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 30) * 1000 + Math.random() * 2000));
    }
  }
}

/**
 * Gerät übernimmt einen bestehenden Eintrag (gleicher Name, „Das bin ich“): neues Token
 * merken und neu verbinden. Stellt die Teilnahme-Seite bereit.
 */
export const AdoptToken = createContext<(token: string) => void>(() => undefined);
