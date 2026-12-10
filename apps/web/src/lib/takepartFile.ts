/** Eine exportierte `.takepart`-Datei als neue Präsentation übernehmen (samt Durchführungen) – liefert die neue ID */
export async function importTakepartFile(file: File): Promise<number> {
  const res = await fetch('/api/presentations/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => null)) as { id?: number; error?: string } | null;
  if (!res.ok || !data?.id) throw new Error(data?.error ?? `Fehler ${res.status}`);
  return data.id;
}

/** Dateiauswahl für `.takepart` */
export const TAKEPART_ACCEPT = '.takepart,application/gzip';
