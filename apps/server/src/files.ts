import {
  cleanFileName,
  contentDisposition,
  inlineDisposition,
  downloadItemKey,
  downloadMime,
  remapTaskTargets,
  renamedFile,
  taskAudienceAt,
  visibleTaskItems,
  type RunState,
  type Slide,
  type SlideConfigs,
} from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAccessBeforeBody } from './access.ts';
import { newPublicId } from './assets.ts';
import { exec, json, one, query, type Conn, type Db } from './db.ts';
import type { LiveHub } from './live.ts';
import { PARTICIPANT_HEADER, participantByToken } from './participants.ts';

/**
 * Dateien zum Herunterladen (Folientyp `download`, Tabelle `files`). Wie bei den Folienbildern ist
 * die zufällige `public_id` das Zugriffsrecht: Beamer und Handys bekommen sie erst mit der Freigabe
 * (`releasedDownloads`), über die Folie selbst nie (`publicDownloadConfig`).
 *
 * Nach einer Freigabe laden oft alle Handys gleichzeitig. Damit nicht jede Anfrage die Datei einzeln
 * aus der Datenbank holt und als eigenen Puffer hält, teilen sich gleichzeitige Abrufe einen Puffer
 * (kurzlebiger Zwischenspeicher, nur Kopie der Datenbank – kein Zustand im Sinne von Regel 3).
 */

/** Obergrenze je Datei; zusätzlich durch `max_allowed_packet` der Datenbank begrenzt */
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
/** Alle Dateien einer Präsentation zusammen – Export (.takepart) und Kopien bleiben handhabbar */
export const MAX_PRESENTATION_FILE_BYTES = 60 * 1024 * 1024;

let packetLimit: number | null = null;
/** Größte Datei, die die Datenbank in einem Befehl annimmt (mit Reserve für den Rest der Anfrage) */
async function fileLimit(db: Db): Promise<number> {
  if (packetLimit === null) {
    const row = await one<{ packet: number }>(db, 'SELECT @@max_allowed_packet AS packet');
    packetLimit = Number(row?.packet ?? 16 * 1024 * 1024);
  }
  return Math.min(MAX_FILE_BYTES, packetLimit - 512 * 1024);
}

const mb = (bytes: number) => `${Math.floor(bytes / 1024 / 1024)} MB`;

/** Kennungen der Dateien einer Datei-Folie */
export function downloadFileIds(config: Record<string, unknown>): string[] {
  const files = (config as Partial<SlideConfigs['download']>).files;
  return Array.isArray(files) ? files.map((f) => f.id).filter((id): id is string => typeof id === 'string') : [];
}

/**
 * Kennungen umschreiben (Kopie, Import); unbekannte fallen weg. Ziele der Aufgaben-Folie
 * (`targets`, Schlüssel `f:<Kennung>`) folgen mit – sonst gälten Gruppen-Unterlagen danach für alle.
 */
export function withFileIds(config: Record<string, unknown>, map: (id: string) => string | undefined): Record<string, unknown> {
  const files = (config as Partial<SlideConfigs['download']>).files ?? [];
  const targets = (config as Partial<SlideConfigs['tasks']>).targets;
  return {
    ...config,
    files: files.flatMap((f) => (map(f.id) ? [{ ...f, id: map(f.id)! }] : [])),
    ...(targets && { targets: remapTaskTargets(targets, map) }),
  };
}

/**
 * Dateien einer Datei-Folie gegen die Tabelle prüfen: nur Dateien dieser Präsentation,
 * Name und Größe aus der Datei (nicht vom Client). `null`, wenn eine fehlt.
 */
export async function checkedDownloadFiles(
  conn: Conn,
  presentationId: number,
  files: SlideConfigs['download']['files'],
): Promise<SlideConfigs['download']['files'] | null> {
  if (files.length === 0) return [];
  const rows = await query<{ public_id: string; name: string; size: number }>(
    conn,
    'SELECT public_id, name, size FROM files WHERE presentation_id = ? AND public_id IN (?)',
    [presentationId, files.map((f) => f.id)],
  );
  const byId = new Map(rows.map((r) => [r.public_id, r]));
  if (files.some((f) => !byId.has(f.id))) return null;
  // Name aus der Folie (umbenannt), aber immer mit der echten Endung; Größe nur aus der Tabelle
  return files.map((f) => ({
    id: f.id,
    name: renamedFile(f.name, byId.get(f.id)!.name),
    size: Number(byId.get(f.id)!.size),
    ...(f.open !== undefined && { open: f.open }),
  }));
}

/** Dateien in eine andere Präsentation kopieren (neue Kennungen); liefert alte → neue */
export async function copyFiles(conn: Conn, fromId: number, toId: number, used: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const id of new Set(used)) {
    const fresh = newPublicId();
    const result = await exec(
      conn,
      'INSERT INTO files (presentation_id, public_id, name, size, data) SELECT ?, ?, name, size, data FROM files WHERE public_id = ? AND presentation_id = ?',
      [toId, fresh, id, fromId],
    );
    if (result.affectedRows > 0) map.set(id, fresh);
  }
  return map;
}

/**
 * Dateien abräumen, auf die keine Folie und keine Version mehr verweist (älter als eine Stunde –
 * frisch hochgeladene stehen noch nicht in der Folie). Ohne `presentationId` für alle.
 */
export async function deleteOrphanFiles(conn: Conn, presentationId: number | null): Promise<number> {
  const result = await exec(
    conn,
    `DELETE f FROM files f
      WHERE ${presentationId === null ? '1 = 1' : 'f.presentation_id = ?'}
        AND f.created_at < UTC_TIMESTAMP(3) - INTERVAL 1 HOUR
        AND NOT EXISTS (
          SELECT 1 FROM slides s
           WHERE s.presentation_id = f.presentation_id AND s.type IN ('download', 'tasks')
             AND JSON_SEARCH(s.config, 'one', f.public_id, NULL, '$.files[*].id') IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM version_assets va WHERE va.public_id = f.public_id)`,
    presentationId === null ? [] : [presentationId],
  );
  return result.affectedRows;
}

/* ───────────── Ausliefern mit gemeinsamem Puffer ───────────── */

interface FileRow {
  name: string;
  data: Buffer;
}
const CACHE_MS = 10 * 60 * 1000;
const CACHE_BYTES = 150 * 1024 * 1024;
const cache = new Map<string, { at: number; size: number; value: Promise<FileRow | undefined> }>();
let cachedBytes = 0;

/** Zwischenspeicher leeren (Präsentation gelöscht) – sonst lieferte er bis zu 10 Min. weiter aus */
export function clearFileCache() {
  cache.clear();
  cachedBytes = 0;
}

function forget(id: string) {
  const hit = cache.get(id);
  if (!hit) return;
  cachedBytes -= hit.size;
  cache.delete(id);
}

function loadFile(db: Db, id: string): Promise<FileRow | undefined> {
  const now = Date.now();
  const hit = cache.get(id);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  forget(id);
  const value = one<FileRow>(
    db,
    'SELECT f.name, f.data FROM files f JOIN presentations p ON p.id = f.presentation_id WHERE f.public_id = ? AND p.deleted_at IS NULL',
    [id],
  ).then(
    (row) => {
      const entry = cache.get(id);
      if (!row || row.data.length > CACHE_BYTES / 2) {
        // Unbekannt oder sehr groß: nicht behalten (gleichzeitige Abrufe teilen ihn trotzdem)
        if (entry?.value === value) setTimeout(() => cache.get(id)?.value === value && forget(id), 0);
        return row;
      }
      if (entry?.value === value) {
        entry.size = row.data.length;
        cachedBytes += row.data.length;
        // Älteste zuerst hinaus (Map behält die Einfügereihenfolge)
        for (const [key] of cache) {
          if (cachedBytes <= CACHE_BYTES) break;
          if (key !== id) forget(key);
        }
      }
      return row;
    },
    (err) => {
      if (cache.get(id)?.value === value) forget(id);
      throw err;
    },
  );
  cache.set(id, { at: now, size: 0, value });
  return value;
}

export function fileRoutes(app: FastifyInstance, db: Db, live: LiveHub) {
  /**
   * Handy meldet „geöffnet“ (Tippen auf Datei oder Link) – fürs Steuerpult. Nur freigegebene Folien
   * dieser Durchführung und nur deren Einträge; je Person und Eintrag ein Mal (INSERT IGNORE).
   * Zählt das Tippen, nicht den fertigen Download.
   */
  app.post(
    '/api/p/downloaded',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (req: FastifyRequest) => String(req.headers[PARTICIPANT_HEADER] ?? req.ip),
        },
      },
    },
    async (request, reply) => {
      const header = request.headers[PARTICIPANT_HEADER];
      const p = await participantByToken(db, typeof header === 'string' ? header : undefined);
      if (!p) return reply.code(401).send({ error: 'Bitte erneut beitreten – die Sitzung ist abgelaufen' });
      const parsed = z.object({ slideId: z.number().int().positive(), item: z.string().max(40) }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Ungültige Meldung' });
      const { slideId, item } = parsed.data;
      const row = await one<{ state: string; ended_at: Date | null; config: string }>(
        db,
        `SELECT r.state, r.ended_at, s.config FROM runs r
           JOIN slides s ON s.presentation_id = r.presentation_id AND s.id = ? AND s.type IN ('download', 'tasks')
          WHERE r.id = ?`,
        [slideId, p.runId],
      );
      if (!row || row.ended_at) return reply.code(404).send({ error: 'Nicht gefunden' });
      const state = json<RunState>(row.state);
      if (!state.downloads?.includes(slideId)) return reply.code(404).send({ error: 'Nicht freigegeben' });
      let config = json<SlideConfigs['download']>(row.config);
      // Aufgaben-Folie mit Unterlagen je Gruppe/Unteraufgabe: nur, was diese Person sehen darf
      if ((config as Partial<SlideConfigs['tasks']>).targets?.length) {
        const slides = await query<{ id: number; type: Slide['type'] }>(
          db,
          'SELECT s.id, s.type FROM slides s JOIN runs r ON r.presentation_id = s.presentation_id WHERE r.id = ? ORDER BY s.position',
          [p.runId],
        );
        const list = slides.map((s) => ({ id: s.id, type: s.type, config: s.id === slideId ? config : {} }) as Slide);
        const audience = taskAudienceAt(
          list,
          list.findIndex((s) => s.id === slideId),
          state,
          p.id,
          Date.now(),
        );
        config = { ...config, ...visibleTaskItems(config, audience) };
      }
      const keys = [...config.files.map(downloadItemKey), ...(config.links ?? []).map(downloadItemKey)];
      if (!keys.includes(item)) return reply.code(404).send({ error: 'Nicht gefunden' });
      const result = await exec(db, 'INSERT IGNORE INTO downloads (run_id, participant_id, slide_id, item) VALUES (?, ?, ?, ?)', [
        p.runId,
        p.id,
        slideId,
        item,
      ]);
      if (result.affectedRows > 0) live.notify(p.runId);
      return { ok: true };
    },
  );

  // Rohe Bytes kommen als application/octet-stream (Parser registriert transfer.ts, Grenze je Route)
  app.post(
    '/api/presentations/:id/files',
    {
      ...requireAccessBeforeBody(db, 'presentation', 'edit'),
      bodyLimit: MAX_FILE_BYTES + 1024,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
      const { name } = z.object({ name: z.string().trim().min(1).max(200) }).parse(request.query);
      const data = request.body;
      if (!Buffer.isBuffer(data) || data.length === 0) return reply.code(400).send({ error: 'Leere Datei' });
      const limit = await fileLimit(db);
      if (data.length > limit) return reply.code(413).send({ error: `Die Datei ist zu groß (höchstens ${mb(limit)}).` });
      const used = await one<{ total: number | null }>(db, 'SELECT SUM(size) AS total FROM files WHERE presentation_id = ?', [id]);
      if (Number(used?.total ?? 0) + data.length > MAX_PRESENTATION_FILE_BYTES) {
        return reply.code(413).send({
          error: `Zusammen höchstens ${mb(MAX_PRESENTATION_FILE_BYTES)} Dateien je Präsentation – bitte nicht mehr benötigte entfernen.`,
        });
      }
      const publicId = newPublicId();
      // Steuerzeichen und Pfade raus – der Name landet in Header und Liste
      const clean = cleanFileName(name) || 'datei';
      await exec(db, 'INSERT INTO files (presentation_id, public_id, name, size, data) VALUES (?, ?, ?, ?, ?)', [
        id,
        publicId,
        clean,
        data.length,
        data,
      ]);
      return { id: publicId, name: clean, size: data.length };
    },
  );

  // Mit Namen im Pfad (`fileUrl`): Der in der Folie vergebene Name wird zum Dateinamen –
  // immer mit der echten Endung (`renamedFile`), der Inhaltstyp kommt nur aus dem hochgeladenen Namen.
  const serve = async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = z
      .object({ file: z.string().regex(/^[A-Za-z0-9_-]{32}$/), name: z.string().max(600).optional() })
      .safeParse(request.params);
    if (!parsed.success) return reply.code(404).send({ error: 'Nicht gefunden' });
    // `?open=1`: PDFs im Browser (neuer Tab) – alles andere bleibt ein Anhang
    const open = (request.query as { open?: string } | undefined)?.open === '1';
    return sendStoredFile(db, reply, parsed.data.file, parsed.data.name, open);
  };
  app.get('/api/files/:file', serve);
  app.get('/api/files/:file/:name', serve);
}

/**
 * Datei ausliefern (auch für das geteilte Fotoprotokoll): Name aus der Folie mit echter Endung,
 * Inhaltstyp nur aus dem hochgeladenen Namen, `open` = PDF im Browser.
 */
export async function sendStoredFile(db: Db, reply: FastifyReply, fileId: string, shownName: string | undefined, open: boolean) {
  const row = await loadFile(db, fileId);
  if (!row) return reply.code(404).send({ error: 'Nicht gefunden' });
  const name = shownName ? renamedFile(shownName, row.name) : row.name;
  const disposition = open ? inlineDisposition(row.name, name) : contentDisposition(name);
  const inline = disposition.startsWith('inline;');
  return (
    reply
      .header('Content-Type', downloadMime(row.name))
      .header('Content-Disposition', disposition)
      .header('X-Content-Type-Options', 'nosniff')
      // Im Browser geöffnete PDFs ohne `sandbox` – Safari (iPhone) und Firefox zeigen PDFs in einem
      // Sandbox-Dokument teils nicht an. Sicher bleibt es, weil inline nur `application/pdf` mit
      // `nosniff` ausgeliefert wird (nie als Seite gedeutet); alles andere bleibt Anhang mit Sandbox.
      .header('Content-Security-Policy', inline ? "default-src 'none'; frame-ancestors 'none'" : "default-src 'none'; sandbox")
      .header('Cache-Control', 'private, max-age=86400')
      .send(row.data)
  );
}
