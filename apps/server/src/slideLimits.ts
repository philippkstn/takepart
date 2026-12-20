import { MAX_PRESENTATION_CONTENT_BYTES, MAX_SLIDES_PER_PRESENTATION } from '@slides/shared';
import { exec, one, type Conn } from './db.ts';

/**
 * Feste Obergrenzen je Präsentation: Anzahl Folien und Bytes aus Folien-Konfiguration plus
 * Sprechernotizen. Ohne sie hielten Editor, Versionen und Export mehrere riesige Kopien im
 * Speicher des einen Servers. Geprüft immer in der Transaktion, nach dem `FOR UPDATE` auf die
 * Folien – eine geworfene Grenze rollt alles zurück, die Fehlerbehandlung antwortet mit 409.
 */

const MB = Math.round(MAX_PRESENTATION_CONTENT_BYTES / 1024 / 1024);

const limitError = (message: string) => Object.assign(new Error(message), { statusCode: 409 });

export const tooManySlides = () => limitError(`Höchstens ${MAX_SLIDES_PER_PRESENTATION} Folien je Präsentation`);
export const tooMuchContent = () =>
  limitError(`Folien und Notizen dieser Präsentation wären zu groß (höchstens ${MB} MB, ohne Bilder und Dateien)`);

/** Bytes einer Folie wie in der Datenbank (Konfiguration als JSON plus Notizen) */
export function contentBytes(config: unknown, notes: string | null | undefined): number {
  const text = typeof config === 'string' ? config : JSON.stringify(config ?? {});
  return Buffer.byteLength(text) + Buffer.byteLength(notes ?? '');
}

export interface SlideTotals {
  slides: number;
  bytes: number;
}

/** Jetziger Stand – `CAST … AS CHAR`: MySQL speichert JSON binär, MariaDB als Text */
export async function slideTotals(conn: Conn, presentationId: number): Promise<SlideTotals> {
  const row = await one<{ n: number; bytes: number | string | null }>(
    conn,
    `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(LENGTH(notes), 0) + LENGTH(CAST(config AS CHAR))), 0) AS bytes
       FROM slides WHERE presentation_id = ?`,
    [presentationId],
  );
  return { slides: Number(row?.n ?? 0), bytes: Number(row?.bytes ?? 0) };
}

/** Vor dem Einfügen: Passen `slides` weitere Folien mit zusammen `bytes` noch hinein? */
export async function ensureRoom(conn: Conn, presentationId: number, slides: number, bytes: number): Promise<void> {
  const now = await slideTotals(conn, presentationId);
  if (slides > 0 && now.slides + slides > MAX_SLIDES_PER_PRESENTATION) throw tooManySlides();
  if (bytes > 0 && now.bytes + bytes > MAX_PRESENTATION_CONTENT_BYTES) throw tooMuchContent();
}

/**
 * Nach den Änderungen einer Transaktion (Abgleich, Wiederherstellen): Über einer Grenze nur,
 * wenn es dort nicht schon vorher war oder nicht kleiner geworden ist – so lässt sich eine
 * zu große Präsentation (von vor den Grenzen) immer noch verkleinern.
 */
export async function ensureNotGrown(conn: Conn, presentationId: number, before: SlideTotals): Promise<void> {
  const after = await slideTotals(conn, presentationId);
  if (after.slides > MAX_SLIDES_PER_PRESENTATION && after.slides > before.slides) throw tooManySlides();
  if (after.bytes > MAX_PRESENTATION_CONTENT_BYTES && after.bytes > before.bytes) throw tooMuchContent();
}

/** Prüfung ohne Datenbank – für eine neue Präsentation (Duplizieren) */
export function ensureFits(slides: { config: unknown; notes: string | null | undefined }[]): void {
  if (slides.length > MAX_SLIDES_PER_PRESENTATION) throw tooManySlides();
  if (slides.reduce((sum, s) => sum + contentBytes(s.config, s.notes), 0) > MAX_PRESENTATION_CONTENT_BYTES) throw tooMuchContent();
}

/** Reihenfolge per Fall-Unterscheidung: eine Anweisung je RENUMBER_CHUNK Folien statt einer je Folie */
const RENUMBER_CHUNK = 500;

/** Folien neu durchnummerieren (Reihenfolge = übergebene IDs; doppelte: die letzte Stelle gilt). */
export async function renumber(conn: Conn, ids: number[]): Promise<void> {
  const positions = new Map<number, number>();
  for (const [i, id] of ids.entries()) positions.set(id, i);
  const entries = [...positions];
  for (let start = 0; start < entries.length; start += RENUMBER_CHUNK) {
    const chunk = entries.slice(start, start + RENUMBER_CHUNK);
    await exec(
      conn,
      `UPDATE slides SET position = CASE id ${chunk.map(() => 'WHEN ? THEN ?').join(' ')} END WHERE id IN (?)`,
      [...chunk.flat(), chunk.map(([id]) => id)],
    );
  }
}
