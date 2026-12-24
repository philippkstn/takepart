import { NO_CONNECTION, statusMessage } from './api.ts';

/** Eine exportierte `.takepart`-Datei als neue Präsentation übernehmen (samt Durchführungen) – liefert die neue ID */
export async function importTakepartFile(file: File): Promise<number> {
  let res: Response;
  try {
    res = await fetch('/api/presentations/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
      credentials: 'same-origin',
    });
  } catch {
    throw new Error(NO_CONNECTION);
  }
  const data = (await res.json().catch(() => null)) as { id?: number; error?: string } | null;
  if (!res.ok || !data?.id) throw new Error(data?.error ?? statusMessage(res.status));
  return data.id;
}

/** Dateiauswahl für `.takepart` */
export const TAKEPART_ACCEPT = '.takepart,application/gzip';
