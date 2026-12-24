import { authRequest, NO_CONNECTION, statusMessage } from './api.ts';
import type { RenderedPage } from './importDeck.ts';

async function send(path: string, body: Blob | string, method: string, type: string) {
  // Im PowerPoint-Add-in mit Token statt Cookie
  let res: Response;
  try {
    res = await fetch(path, { method, ...authRequest({ 'Content-Type': type }), body });
  } catch {
    throw new Error(NO_CONNECTION);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? statusMessage(res.status));
  }
  return res.json() as Promise<unknown>;
}

/**
 * Gerenderte PDF-Seite hochladen: Bild, Miniatur, Druckbild in doppelter
 * Auflösung und Textebene. Liefert die Kennung des neuen Bilds.
 */
export async function uploadPage(presentationId: number, page: RenderedPage): Promise<string> {
  const { asset } = (await send(
    `/api/presentations/${presentationId}/assets?width=${page.width}&height=${page.height}`,
    page.full,
    'POST',
    page.full.type,
  )) as { asset: string };
  await Promise.all([
    send(`/api/assets/${asset}/thumb`, page.thumb, 'PUT', page.thumb.type),
    send(`/api/assets/${asset}/hires`, page.hires, 'PUT', page.hires.type),
    page.text.length > 0 ? send(`/api/assets/${asset}/text`, JSON.stringify({ runs: page.text }), 'PUT', 'application/json') : null,
  ]);
  return asset;
}

/** Startbild der Seite (alle Elemente vor ihren Ausgängen) hochladen – nur wenn es eins gibt */
export async function uploadStartImage(presentationId: number, page: RenderedPage): Promise<string | null> {
  if (!page.start) return null;
  const { asset } = (await send(
    `/api/presentations/${presentationId}/assets?width=${page.width}&height=${page.height}`,
    page.start,
    'POST',
    page.start.type,
  )) as { asset: string };
  return asset;
}

/** Datei für eine Datei-Folie hochladen (Unterlagen, Aufgaben) – Name und Größe setzt der Server */
export async function uploadFile(presentationId: number, file: File): Promise<{ id: string; name: string; size: number }> {
  return (await send(
    `/api/presentations/${presentationId}/files?name=${encodeURIComponent(file.name)}`,
    file,
    'POST',
    'application/octet-stream',
  )) as { id: string; name: string; size: number };
}
