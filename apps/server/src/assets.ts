import { randomBytes } from 'node:crypto';
import { assetId, cleanTextRuns } from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAccessBeforeBody } from './access.ts';
import { exec, one, type Conn, type Db } from './db.ts';

/**
 * Bilder importierter Folien. Die Web-App rendert PDF-Seiten im Browser und lädt
 * jede Seite einzeln als WebP/JPEG/PNG hoch – auf dem Server läuft keine
 * PDF- oder Office-Software.
 *
 * Ausgeliefert wird über eine zufällige, nicht erratbare Kennung (public_id),
 * die zugleich die Zugriffskontrolle ist – wie beim Anzeige-Link. Beamer und
 * Handys der Teilnehmenden laden die Bilder ohne Anmeldung.
 */

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
/** Druckbild (doppelte Auflösung) darf größer sein */
export const MAX_HIRES_BYTES = 12 * 1024 * 1024;
const IMAGE_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;

/** Bildformat an den ersten Bytes erkennen – der Content-Type allein reicht nicht. */
export function sniffImage(data: Buffer): (typeof IMAGE_TYPES)[number] | null {
  if (data.length > 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length > 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

export const newPublicId = () => randomBytes(24).toString('base64url');

/** Bildkennungen einer Bildfolie: Folienbild und ggf. Startbild der Animationen */
export function imageAssetIds(config: Record<string, unknown>): string[] {
  const builds = config.builds as { startImage?: unknown } | undefined;
  return [config.asset, builds?.startImage].filter((v): v is string => typeof v === 'string');
}

/** Bildkennungen einer Bildfolie umschreiben (Duplizieren, Import); unbekannte bleiben bzw. entfallen beim Startbild */
export function withAssetIds(config: unknown, map: (id: string) => string | undefined): Record<string, unknown> {
  const c = (config ?? {}) as Record<string, unknown>;
  const builds = c.builds as Record<string, unknown> | undefined;
  const start = typeof builds?.startImage === 'string' ? map(builds.startImage) : undefined;
  return {
    ...c,
    asset: typeof c.asset === 'string' ? map(c.asset) : c.asset,
    ...(builds ? { builds: { ...builds, startImage: start } } : {}),
  };
}

/** Bilder einer Präsentation entfernen, auf die keine Folie mehr verweist. */
export async function deleteOrphanAssets(conn: Conn, presentationId: number): Promise<number> {
  const result = await exec(
    conn,
    `DELETE a FROM assets a
      WHERE a.presentation_id = ?
        AND a.created_at < UTC_TIMESTAMP(3) - INTERVAL 1 HOUR
        AND NOT EXISTS (
          SELECT 1 FROM slides s
           WHERE s.presentation_id = a.presentation_id AND s.type = 'image'
             AND (JSON_VALUE(s.config, '$.asset') = a.public_id OR JSON_VALUE(s.config, '$.builds.startImage') = a.public_id))
        -- Bilder, die eine gespeicherte Version braucht, bleiben für die Wiederherstellung
        AND NOT EXISTS (SELECT 1 FROM version_assets va WHERE va.public_id = a.public_id)`,
    [presentationId],
  );
  if (result.affectedRows > 0) clearAssetCache();
  return result.affectedRows;
}

/**
 * Bilder abgebrochener Importe aufräumen: älter als einen Tag und von keiner
 * Folie verwendet. Läuft beim Start und danach alle sechs Stunden.
 */
export async function deleteAllOrphanAssets(conn: Conn): Promise<number> {
  const result = await exec(
    conn,
    `DELETE a FROM assets a
      WHERE a.created_at < UTC_TIMESTAMP(3) - INTERVAL 1 DAY
        AND NOT EXISTS (
          SELECT 1 FROM slides s
           WHERE s.presentation_id = a.presentation_id AND s.type = 'image'
             AND (JSON_VALUE(s.config, '$.asset') = a.public_id OR JSON_VALUE(s.config, '$.builds.startImage') = a.public_id))
        -- Bilder, die eine gespeicherte Version braucht, bleiben für die Wiederherstellung
        AND NOT EXISTS (SELECT 1 FROM version_assets va WHERE va.public_id = a.public_id)`,
  );
  if (result.affectedRows > 0) clearAssetCache();
  return result.affectedRows;
}

/**
 * Bilder einer Präsentation in eine andere kopieren – nur die genannten (die von
 * Folien verwendeten, nicht die, die nur noch Versionen brauchen); liefert alte → neue Kennung.
 */
export async function copyAssets(conn: Conn, fromId: number, toId: number, used: string[]): Promise<Map<string, string>> {
  const wanted = new Set(used);
  const rows = await conn.query<import('mysql2').RowDataPacket[]>('SELECT public_id FROM assets WHERE presentation_id = ?', [fromId]);
  const map = new Map<string, string>();
  for (const r of rows[0] as { public_id: string }[]) {
    if (!wanted.has(r.public_id)) continue;
    const fresh = newPublicId();
    await exec(
      conn,
      `INSERT INTO assets (presentation_id, public_id, mime, width, height, data, thumb, thumb_mime, hires, hires_mime, text_layer)
       SELECT ?, ?, mime, width, height, data, thumb, thumb_mime, hires, hires_mime, text_layer FROM assets WHERE public_id = ?`,
      [toId, fresh, r.public_id],
    );
    map.set(r.public_id, fresh);
  }
  return map;
}

/* ───────────── Ausliefern mit gemeinsamem Puffer ───────────── */

/**
 * Beamer und 300 Handys holen dasselbe Folienbild fast gleichzeitig. Ohne gemeinsamen Puffer
 * läse jeder Abruf den Blob (bis 12 MB) neu in einen eigenen Buffer – wer nicht liest, hielte ihn
 * fest. Darum: ein Ladevorgang je Bild (gleichzeitige Abrufe warten auf denselben), höchstens
 * BLOB_LOADS Blobs zugleich aus der Datenbank, behalten bis ASSET_CACHE_MS bzw. ASSET_CACHE_BYTES.
 * Einträge zählen die Antworten, die sie gerade senden (`refs`); belegt bleiben sie auch, wenn sie
 * schon aus dem Puffer geflogen sind. Sind mehr als ASSET_IN_USE_BYTES belegt, gibt es für noch
 * nicht geladene Bilder 503 statt eines weiteren Blobs. Reine Optimierung, keine Daten.
 */
const MB = 1024 * 1024;
const ASSET_CACHE_MS = 10 * 60 * 1000;
const ASSET_CACHE_BYTES = 100 * MB;
const ASSET_IN_USE_BYTES = 300 * MB;
/** Längste Zeit für eine Antwort (samt Warten) – danach wird die Verbindung getrennt */
const ASSET_SEND_MS = 2 * 60 * 1000;
const BLOB_LOADS = 2;

type AssetColumn = 'data' | 'thumb' | 'hires';
interface AssetBody {
  body: Buffer;
  type: string;
}
interface AssetEntry {
  key: string;
  at: number;
  /** Bytes, sobald geladen (vorher 0) */
  size: number;
  /** Antworten, die den Eintrag gerade senden */
  refs: number;
  value: Promise<AssetBody | typeof BUSY | undefined>;
}
/** Gerade zu viel belegt – Antwort 503 */
const BUSY = Symbol('busy');

/** Schlüssel `${Spalte}:${public_id aus der Zeile}` – nie die Schreibweise aus der Adresse (Vergleich ohne Groß/klein) */
const assetCache = new Map<string, AssetEntry>();
/** Bytes geladener Einträge im Puffer */
let cachedBytes = 0;
/** Bytes von Einträgen mit laufenden Antworten (im Puffer oder schon herausgefallen) */
let inUseBytes = 0;

function dropAsset(entry: AssetEntry) {
  if (assetCache.get(entry.key) !== entry) return;
  assetCache.delete(entry.key);
  cachedBytes -= entry.size;
}

/** Abgelaufene und – über dem Budget – älteste unbenutzte Einträge entfernen */
function evictAssets() {
  const now = Date.now();
  for (const entry of assetCache.values()) {
    if (entry.refs > 0) continue;
    if (now - entry.at >= ASSET_CACHE_MS || cachedBytes > ASSET_CACHE_BYTES) dropAsset(entry);
  }
}

/** Puffer leeren (Bilder gelöscht, Präsentation im Papierkorb, Konto gelöscht) – belegte Antworten laufen weiter */
export function clearAssetCache() {
  for (const entry of assetCache.values()) dropAsset(entry);
}

/** Alle Fassungen eines Bildes vergessen (neue Miniatur bzw. neues Druckbild) */
function forgetAsset(publicId: string) {
  const id = publicId.toLowerCase();
  for (const entry of assetCache.values()) if (entry.key.slice(entry.key.indexOf(':') + 1).toLowerCase() === id) dropAsset(entry);
}

let blobLoads = 0;
const blobWaiting: (() => void)[] = [];
/** Höchstens BLOB_LOADS Blobs zugleich – jeder hält eine der 8 Verbindungen und bis zu 12 MB */
async function blobSlot<T>(load: () => Promise<T>): Promise<T> {
  while (blobLoads >= BLOB_LOADS) await new Promise<void>((resolve) => blobWaiting.push(resolve));
  blobLoads++;
  try {
    return await load();
  } finally {
    blobLoads--;
    blobWaiting.shift()?.();
  }
}

const MIME_COLUMN: Record<AssetColumn, string> = { data: 'mime', thumb: 'thumb_mime', hires: 'hires_mime' };

/** Eintrag holen bzw. laden und belegen – `null`, wenn gerade zu viel belegt ist */
function acquireAsset(db: Db, column: AssetColumn, publicId: string): AssetEntry | null {
  const key = `${column}:${publicId}`;
  const now = Date.now();
  let entry = assetCache.get(key);
  if (entry && now - entry.at >= ASSET_CACHE_MS) {
    dropAsset(entry);
    entry = undefined;
  }
  if (!entry) {
    evictAssets();
    if (inUseBytes > ASSET_IN_USE_BYTES) return null;
    const fresh: AssetEntry = { key, at: now, size: 0, refs: 0, value: Promise.resolve(undefined) };
    assetCache.set(key, fresh);
    entry = fresh;
    // Erst belegen, dann laden: `blobSlot` ruft das Laden bei freiem Platz sofort auf (prüft `refs`)
    entry.refs++;
    fresh.value = blobSlot(async () => {
      // Erst jetzt laden – gewartet haben vielleicht viele verschiedene Bilder: Die Grenze gilt
      // für jeden Blob einzeln (sonst kämen alle wartenden an ihr vorbei), niemand wartet mehr → gar nicht
      if (fresh.refs === 0) return null;
      if (inUseBytes > ASSET_IN_USE_BYTES) return BUSY;
      const row = await one<{ body: Buffer | null; type: string | null }>(
        db,
        `SELECT ${column} AS body, ${MIME_COLUMN[column]} AS type FROM assets WHERE public_id = ?`,
        [publicId],
      );
      // Noch im Platz zählen – sonst prüfte der nächste wartende Blob gegen den alten Stand
      if (row?.body && row.type) {
        fresh.size = row.body.length;
        if (fresh.refs > 0) inUseBytes += fresh.size;
      }
      return row;
    }).then(
      (row) => {
        if (row === BUSY) {
          dropAsset(fresh);
          return BUSY;
        }
        if (!row?.body || !row.type) {
          dropAsset(fresh);
          return undefined;
        }
        // Inzwischen vergessen (neue Miniatur …): ausliefern, aber nicht behalten
        if (assetCache.get(key) === fresh) {
          cachedBytes += fresh.size;
          evictAssets();
        }
        return { body: row.body, type: row.type };
      },
      (err: unknown) => {
        dropAsset(fresh);
        throw err;
      },
    );
    return entry;
  }
  entry.refs++;
  if (entry.refs === 1) inUseBytes += entry.size;
  return entry;
}

function releaseAsset(entry: AssetEntry) {
  entry.refs--;
  if (entry.refs === 0) inUseBytes -= entry.size;
  if (cachedBytes > ASSET_CACHE_BYTES) evictAssets();
}

export function assetRoutes(app: FastifyInstance, db: Db) {
  // Rohe Bilddaten als Body (nur für die Upload-Routen relevant; alle anderen erwarten JSON). Ohne eigene
  // Grenze: Es gilt die der Route, sonst die allgemeine (64 KB) – die Upload-Routen setzen ihre selbst.
  app.addContentTypeParser([...IMAGE_TYPES], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  const uploadQuery = z.object({ width: z.coerce.number().int().min(1).max(10000), height: z.coerce.number().int().min(1).max(10000) });

  app.post(
    '/api/presentations/:id/assets',
    { ...requireAccessBeforeBody(db, 'presentation', 'edit'), bodyLimit: MAX_IMAGE_BYTES },
    async (request, reply) => {
      const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
      const { width, height } = uploadQuery.parse(request.query);
      const data = request.body;
      if (!Buffer.isBuffer(data)) return reply.code(415).send({ error: 'Bitte ein Bild (WebP, JPEG, PNG) senden' });
      const mime = sniffImage(data);
      if (!mime) return reply.code(415).send({ error: 'Unbekanntes Bildformat' });
      const pres = await one<{ id: number }>(db, 'SELECT id FROM presentations WHERE id = ?', [id]);
      if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });
      const publicId = newPublicId();
      await exec(db, 'INSERT INTO assets (presentation_id, public_id, mime, width, height, data) VALUES (?, ?, ?, ?, ?, ?)', [
        id,
        publicId,
        mime,
        width,
        height,
        data,
      ]);
      return { asset: publicId };
    },
  );

  app.put(
    '/api/assets/:asset/thumb',
    { ...requireAccessBeforeBody(db, 'asset', 'edit', 'asset'), bodyLimit: MAX_IMAGE_BYTES },
    async (request, reply) => {
      const { asset } = z.object({ asset: assetId }).parse(request.params);
      const data = request.body;
      const mime = Buffer.isBuffer(data) ? sniffImage(data) : null;
      if (!Buffer.isBuffer(data) || !mime) return reply.code(415).send({ error: 'Unbekanntes Bildformat' });
      const result = await exec(db, 'UPDATE assets SET thumb = ?, thumb_mime = ? WHERE public_id = ?', [data, mime, asset]);
      if (result.affectedRows === 0) return reply.code(404).send({ error: 'Bild nicht gefunden' });
      forgetAsset(asset);
      return { ok: true };
    },
  );

  /** Druckbild in doppelter Auflösung – für Fotoprotokoll und große Beamer */
  app.put(
    '/api/assets/:asset/hires',
    { ...requireAccessBeforeBody(db, 'asset', 'edit', 'asset'), bodyLimit: MAX_HIRES_BYTES },
    async (request, reply) => {
      const { asset } = z.object({ asset: assetId }).parse(request.params);
      const data = request.body;
      const mime = Buffer.isBuffer(data) ? sniffImage(data) : null;
      if (!Buffer.isBuffer(data) || !mime) return reply.code(415).send({ error: 'Unbekanntes Bildformat' });
      const result = await exec(db, 'UPDATE assets SET hires = ?, hires_mime = ? WHERE public_id = ?', [data, mime, asset]);
      if (result.affectedRows === 0) return reply.code(404).send({ error: 'Bild nicht gefunden' });
      forgetAsset(asset);
      return { ok: true };
    },
  );

  /** Textebene der PDF-Seite (`TextRun[]`), unsichtbar über dem Bild im Fotoprotokoll */
  app.put(
    '/api/assets/:asset/text',
    { ...requireAccessBeforeBody(db, 'asset', 'edit', 'asset'), bodyLimit: 2 * 1024 * 1024 },
    async (request, reply) => {
      const { asset } = z.object({ asset: assetId }).parse(request.params);
      const runs = cleanTextRuns((request.body as { runs?: unknown } | null)?.runs);
      const result = await exec(db, 'UPDATE assets SET text_layer = ? WHERE public_id = ?', [
        runs.length ? JSON.stringify(runs) : null,
        asset,
      ]);
      if (result.affectedRows === 0) return reply.code(404).send({ error: 'Bild nicht gefunden' });
      return { ok: true };
    },
  );

  app.get('/api/assets/:asset/text', async (request, reply) => {
    const parsed = z.object({ asset: assetId }).safeParse(request.params);
    if (!parsed.success) return reply.code(404).send({ error: 'Nicht gefunden' });
    const row = await one<{ text_layer: string | null }>(
      db,
      'SELECT text_layer FROM assets WHERE public_id = ? AND presentation_id IN (SELECT id FROM presentations WHERE deleted_at IS NULL)',
      [parsed.data.asset],
    );
    if (!row) return reply.code(404).send({ error: 'Nicht gefunden' });
    // Nicht immutable: die Textebene wird nach dem Bild hochgeladen
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.type('application/json').send(row.text_layer ?? '[]');
  });

  /**
   * Bild ausliefern – öffentlich, nur über die Kennung. Erst die Zeile ohne Blob (gelöscht oder im
   * Papierkorb → 404, nie zwischengespeichert), dann der Blob über den gemeinsamen Zwischenspeicher.
   * Jede Antwort hat höchstens ASSET_SEND_MS – wer nicht liest, hält den Puffer nicht länger fest.
   */
  const serve = (variant: 'data' | 'thumb' | 'hires') => async (request: FastifyRequest, reply: FastifyReply) => {
    const res = reply.raw;
    let entry: AssetEntry | null = null;
    let closed = false;
    const timer = setTimeout(() => res.destroy(), ASSET_SEND_MS);
    // Vor dem ersten await: Geht die Verbindung währenddessen zu, ist „close“ sonst schon vorbei
    res.once('close', () => {
      closed = true;
      clearTimeout(timer);
      if (entry) releaseAsset(entry);
      entry = null;
    });
    const parsed = z.object({ asset: assetId }).safeParse(request.params);
    if (!parsed.success) return reply.code(404).send({ error: 'Nicht gefunden' });
    const meta = await one<{ public_id: string; thumb_mime: string | null; hires_mime: string | null }>(
      db,
      `SELECT a.public_id, a.thumb_mime, a.hires_mime FROM assets a JOIN presentations p ON p.id = a.presentation_id
        WHERE a.public_id = ? AND p.deleted_at IS NULL`,
      [parsed.data.asset],
    );
    if (!meta) return reply.code(404).send({ error: 'Nicht gefunden' });
    if (closed) return reply;
    // Miniatur bzw. Druckbild, falls vorhanden – sonst das volle Bild (dann derselbe Eintrag wie dieses)
    const column = variant === 'thumb' && meta.thumb_mime ? 'thumb' : variant === 'hires' && meta.hires_mime ? 'hires' : 'data';
    const acquired = acquireAsset(db, column, meta.public_id);
    const busy = () => reply.code(503).header('Retry-After', '20').send({ error: 'Gerade sehr viele Abrufe – bitte gleich noch einmal' });
    if (!acquired) return busy();
    entry = acquired;
    const asset = await acquired.value;
    if (asset === BUSY) return busy();
    if (!asset) return reply.code(404).send({ error: 'Nicht gefunden' });
    if (closed) return reply;
    return reply
      .header('Content-Type', asset.type)
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(asset.body);
  };
  app.get('/api/assets/:asset', serve('data'));
  app.get('/api/assets/:asset/thumb', serve('thumb'));
  // Ohne Druckbild (ältere Importe) das normale Bild
  app.get('/api/assets/:asset/hires', serve('hires'));
}
