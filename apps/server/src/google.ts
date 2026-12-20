import { createHash } from 'node:crypto';
import { anchorKey, buildsConfig, isAnchorKey, manualBuildsOutcome, MAX_SLIDES_PER_PRESENTATION, syncedImageConfig } from '@slides/shared';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAccess, requireAccessBeforeBody } from './access.ts';
import { exec, json, one, query, transaction, type Conn, type Db } from './db.ts';
import { touchOf, touchPresentation, type EditHub } from './editing.ts';
import type { LiveHub } from './live.ts';
import { insertSlide } from './presentations.ts';
import { ensureNotGrown, renumber, slideTotals } from './slideLimits.ts';
import { keepSections } from './sections.ts';
import { loadSkipped } from './skipped.ts';
import { snapshotVersion } from './versions.ts';

/**
 * Verknüpfung mit einer Quelle: Google Slides über den Freigabelink („Jeder mit dem Link“,
 * `kind = 'google'`) oder eine PowerPoint-Datei (`kind = 'file'`, `file_id` = Dateiname).
 * Beim Datei-Abgleich wählen die Vortragenden PPTX und PDF selbst aus – der Server
 * holt nichts und prüft nicht im Hintergrund, nur `/source/apply` ist gemeinsam.
 *
 *
 * Der Server holt PDF und PPTX von Google (im Browser verhindert CORS das) und
 * erkennt Änderungen an der Prüfsumme des PDFs – das ist bei unverändertem
 * Foliensatz bytegleich, die PPTX nicht. Gerendert wird weiterhin im Browser
 * (keine PDF-Software auf dem Server): Editor und Steuerpult laden die Dateien
 * über `/source/file/…`, rendern wie beim Import und schicken das Ergebnis an
 * `/source/apply`. Der Hintergrund-Abgleich prüft nur und meldet „neue Fassung“.
 *
 * Nie während einer laufenden Durchführung (Bilder wechselten mitten im Vortrag).
 */

const FILE_ID = /^[A-Za-z0-9_-]{20,100}$/;
const MAX_BYTES = 150 * 1024 * 1024;
const TIMEOUT_MS = 90_000;
const ALLOWED_HOSTS = (host: string) => host === 'docs.google.com' || host.endsWith('.googleusercontent.com');
/** Hintergrund-Prüfung höchstens so oft je Präsentation */
const CHECK_EVERY_MINUTES = 30;

export class SourceError extends Error {}

/** Google-Kennung aus einem Freigabe- oder Bearbeitungslink */
export function googleFileId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return FILE_ID.test(url.trim()) ? url.trim() : null;
  }
  if (parsed.hostname !== 'docs.google.com') return null;
  const m = /^\/presentation\/(?:u\/\d+\/)?d\/([^/]+)/.exec(parsed.pathname);
  if (!m || m[1] === 'e') return null;
  return FILE_ID.test(m[1]!) ? m[1]! : null;
}

export const googleUrl = (fileId: string) => `https://docs.google.com/presentation/d/${fileId}/edit`;

/** Export von Google holen – nur von Google-Hosts, mit Zeit- und Größengrenze */
export async function fetchGoogleExport(fileId: string, format: 'pdf' | 'pptx'): Promise<Buffer> {
  if (!FILE_ID.test(fileId)) throw new SourceError('Ungültige Google-Kennung');
  let url = `https://docs.google.com/presentation/d/${fileId}/export/${format}`;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop < 6; hop++) {
    let res: Response;
    try {
      res = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'TakePart' } });
    } catch {
      throw new SourceError('Google Slides ist gerade nicht erreichbar');
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      await res.body?.cancel();
      if (!next) throw new SourceError('Google Slides hat unerwartet geantwortet');
      const target = new URL(next, url);
      // Anmeldeseite statt Datei: nicht öffentlich geteilt
      if (target.hostname === 'accounts.google.com') throw notShared();
      if (target.protocol !== 'https:' || !ALLOWED_HOSTS(target.hostname)) throw new SourceError('Google Slides hat unerwartet umgeleitet');
      url = target.toString();
      continue;
    }
    if (res.status === 404) throw new SourceError('Diese Präsentation gibt es bei Google nicht (mehr). Bitte den Link prüfen.');
    if (res.status === 401 || res.status === 403) throw notShared();
    if (!res.ok || !res.body) throw new SourceError(`Google Slides antwortet mit Fehler ${res.status}`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) throw tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_BYTES) throw tooLarge();
      chunks.push(Buffer.from(chunk));
    }
    const data = Buffer.concat(chunks);
    // Am Inhalt prüfen: nicht geteilte Präsentationen liefern oft eine HTML-Seite mit Status 200
    const ok = format === 'pdf' ? data.subarray(0, 5).toString('latin1') === '%PDF-' : data[0] === 0x50 && data[1] === 0x4b;
    if (!ok) throw notShared();
    return data;
  }
  throw new SourceError('Google Slides leitet zu oft um');
}

const notShared = () =>
  new SourceError(
    'Google gibt die Präsentation nicht heraus. Bitte in Google Slides unter „Freigeben“ „Jeder mit dem Link“ einstellen ' +
      '(und Herunterladen für Betrachter nicht sperren).',
  );
const tooLarge = () => new SourceError('Die Präsentation ist zu groß (höchstens 150 MB)');

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

interface SourceRow {
  kind: string;
  file_id: string;
  auto_sync: number;
  synced_hash: string | null;
  synced_at: Date | null;
  remote_hash: string | null;
  checked_at: Date | null;
  error: string | null;
}

export type SourceKind = 'google' | 'file';

export interface SourceInfo {
  kind: SourceKind;
  /** Google: Link auf die Präsentation */
  url: string | null;
  /** PowerPoint: Name der zuletzt abgeglichenen Datei */
  name: string | null;
  autoSync: boolean;
  syncedHash: string | null;
  syncedAt: Date | null;
  checkedAt: Date | null;
  /** Seit dem letzten Abgleich hat sich bei Google etwas geändert (oder es gab noch keinen) */
  changed: boolean;
  error: string | null;
}

export async function sourceInfo(db: Conn, presentationId: number): Promise<SourceInfo | null> {
  const row = await one<SourceRow>(db, 'SELECT * FROM presentation_sources WHERE presentation_id = ?', [presentationId]);
  if (!row) return null;
  const kind: SourceKind = row.kind === 'file' ? 'file' : 'google';
  return {
    kind,
    url: kind === 'google' ? googleUrl(row.file_id) : null,
    name: kind === 'file' ? row.file_id : null,
    autoSync: !!row.auto_sync,
    syncedHash: row.synced_hash,
    syncedAt: row.synced_at,
    checkedAt: row.checked_at,
    changed: !row.synced_hash || (!!row.remote_hash && row.remote_hash !== row.synced_hash),
    error: row.error,
  };
}

/** Bei Google nachsehen, ob sich etwas geändert hat; speichert Prüfsumme bzw. Fehler */
async function checkSource(db: Db, presentationId: number): Promise<{ changed: boolean; error: string | null } | null> {
  const row = await one<SourceRow>(db, 'SELECT * FROM presentation_sources WHERE presentation_id = ?', [presentationId]);
  if (!row || row.kind !== 'google') return null;
  try {
    const hash = sha256(await fetchGoogleExport(row.file_id, 'pdf'));
    await exec(
      db,
      'UPDATE presentation_sources SET remote_hash = ?, checked_at = UTC_TIMESTAMP(3), error = NULL WHERE presentation_id = ?',
      [hash, presentationId],
    );
    return { changed: hash !== row.synced_hash, error: null };
  } catch (err) {
    const message = err instanceof SourceError ? err.message : 'Abruf bei Google fehlgeschlagen';
    await exec(db, 'UPDATE presentation_sources SET checked_at = UTC_TIMESTAMP(3), error = ? WHERE presentation_id = ?', [
      message.slice(0, 300),
      presentationId,
    ]);
    return { changed: false, error: message };
  }
}

/**
 * Hintergrund: verknüpfte Präsentationen mit automatischem Abgleich, die in den
 * letzten 60 Tagen bearbeitet oder durchgeführt wurden, alle CHECK_EVERY_MINUTES
 * prüfen. Meldet offenen Editoren, wenn es eine neue Fassung gibt.
 */
export async function checkSources(db: Db, edits: EditHub, log: FastifyBaseLogger): Promise<void> {
  const due = await query<{ presentation_id: number; remote_hash: string | null }>(
    db,
    `SELECT s.presentation_id, s.remote_hash FROM presentation_sources s JOIN presentations p ON p.id = s.presentation_id
      WHERE s.auto_sync = 1 AND s.kind = 'google'
        AND (s.checked_at IS NULL OR s.checked_at < UTC_TIMESTAMP(3) - INTERVAL ${CHECK_EVERY_MINUTES} MINUTE)
        AND p.updated_at > UTC_TIMESTAMP(3) - INTERVAL 60 DAY
        AND p.deleted_at IS NULL
      ORDER BY s.checked_at IS NOT NULL, s.checked_at
      LIMIT 10`,
  );
  for (const s of due) {
    const result = await checkSource(db, s.presentation_id).catch((err: unknown) => {
      log.warn({ err }, 'Google-Abgleich fehlgeschlagen');
      return null;
    });
    if (result?.changed) edits.changed(s.presentation_id, { by: null, who: null, source: true, slides: [] });
  }
}

const applyItem = z.object({
  asset: z.string(),
  width: z.number().int().min(1).max(10000),
  height: z.number().int().min(1).max(10000),
  title: z.string().max(200).default(''),
  notes: z.string().max(20000).default(''),
  builds: buildsConfig.optional(),
  sourceKey: z.string().max(100).nullable().default(null),
  /** Prüfsumme der Seite samt Notizen (vom Browser: aus der PPTX, `sourcePageHash`; ältere Clients aus dem Bild) */
  pageHash: z.string().length(64).nullable().default(null),
});

export function googleRoutes(app: FastifyInstance, db: Db, live: LiveHub, edits: EditHub) {
  const edit = requireAccess(db, 'presentation', 'edit');
  /** Für `/source/apply` (großes `bodyLimit`): Anmeldung vor dem Body */
  const editBeforeBody = requireAccessBeforeBody(db, 'presentation', 'edit');
  const idParam = z.object({ id: z.coerce.number().int() });
  const notify = (request: Parameters<typeof touchOf>[0], id: number) =>
    edits.changed(id, { by: touchOf(request).client, who: touchOf(request).username, source: true, slides: [] });

  /** Verknüpfen (oder Link ändern) – prüft gleich, ob Google die Präsentation herausgibt */
  app.put('/api/presentations/:id/source', edit, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z.object({ url: z.string().trim().min(1).max(500), autoSync: z.boolean().default(true) }).parse(request.body);
    const fileId = googleFileId(body.url);
    if (!fileId) {
      return reply.code(400).send({
        error:
          'Das ist kein Link auf eine Google-Slides-Präsentation (docs.google.com/presentation/d/…). Veröffentlichte Links (/d/e/…) funktionieren nicht.',
      });
    }
    let hash: string;
    try {
      hash = sha256(await fetchGoogleExport(fileId, 'pdf'));
    } catch (err) {
      if (err instanceof SourceError) return reply.code(422).send({ error: err.message });
      throw err;
    }
    const previous = await one<{ kind: string; file_id: string }>(
      db,
      'SELECT kind, file_id FROM presentation_sources WHERE presentation_id = ?',
      [id],
    );
    const same = previous?.kind === 'google' && previous.file_id === fileId;
    await exec(
      db,
      `INSERT INTO presentation_sources (presentation_id, kind, file_id, auto_sync, remote_hash, checked_at)
       VALUES (?, 'google', ?, ?, ?, UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE kind = 'google', file_id = VALUES(file_id), auto_sync = VALUES(auto_sync),
         remote_hash = VALUES(remote_hash), checked_at = VALUES(checked_at), error = NULL,
         synced_hash = IF(?, synced_hash, NULL)`,
      [id, fileId, body.autoSync ? 1 : 0, hash, same ? 1 : 0],
    );
    // Andere Präsentation oder andere Quelle verknüpft: alte Kennungen passen nicht mehr
    if (previous && !same) await exec(db, 'UPDATE slides SET source_key = NULL WHERE presentation_id = ?', [id]);
    notify(request, id);
    return sourceInfo(db, id);
  });

  /**
   * Mit einer PowerPoint-Datei verknüpfen (vor dem ersten Datei-Abgleich). Wechsel von
   * Google: Kennungen und Stand zurücksetzen – der erste Abgleich ordnet dann der Reihe
   * nach bzw. über die Überschriften zu. Schon verknüpft: nichts ändern (den Dateinamen
   * setzt erst ein erfolgreicher Abgleich, `/source/apply` mit `name`).
   */
  app.put('/api/presentations/:id/source/file', edit, async (request) => {
    const { id } = idParam.parse(request.params);
    const { name } = z.object({ name: z.string().trim().min(1).max(500) }).parse(request.body);
    const previous = await one<{ kind: string }>(db, 'SELECT kind FROM presentation_sources WHERE presentation_id = ?', [id]);
    const fileName = [...name].slice(0, 100).join('');
    if (previous?.kind !== 'file') {
      await exec(
        db,
        `INSERT INTO presentation_sources (presentation_id, kind, file_id, auto_sync)
         VALUES (?, 'file', ?, 0)
         ON DUPLICATE KEY UPDATE kind = 'file', file_id = VALUES(file_id), auto_sync = 0,
           synced_hash = NULL, synced_at = NULL, remote_hash = NULL, checked_at = NULL, error = NULL`,
        [id, fileName],
      );
      await exec(db, 'UPDATE slides SET source_key = NULL WHERE presentation_id = ?', [id]);
    }
    notify(request, id);
    return sourceInfo(db, id);
  });

  app.patch('/api/presentations/:id/source', edit, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const { autoSync } = z.object({ autoSync: z.boolean() }).parse(request.body);
    const result = await exec(db, "UPDATE presentation_sources SET auto_sync = ? WHERE presentation_id = ? AND kind = 'google'", [
      autoSync ? 1 : 0,
      id,
    ]);
    if (result.affectedRows === 0) return reply.code(404).send({ error: 'Keine Verknüpfung' });
    notify(request, id);
    return sourceInfo(db, id);
  });

  /** Verknüpfung lösen – die Folien bleiben */
  app.delete('/api/presentations/:id/source', edit, async (request) => {
    const { id } = idParam.parse(request.params);
    await exec(db, 'DELETE FROM presentation_sources WHERE presentation_id = ?', [id]);
    await exec(db, 'UPDATE slides SET source_key = NULL WHERE presentation_id = ?', [id]);
    notify(request, id);
    return { ok: true };
  });

  app.post(
    '/api/presentations/:id/source/check',
    { ...edit, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = idParam.parse(request.params);
      const result = await checkSource(db, id);
      if (!result) return reply.code(404).send({ error: 'Keine Verknüpfung' });
      notify(request, id);
      return sourceInfo(db, id);
    },
  );

  /** PDF oder PPTX für den Abgleich im Browser; die Prüfsumme des PDFs steht im Header */
  app.get(
    '/api/presentations/:id/source/file/:format',
    { ...edit, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id, format } = z.object({ id: z.coerce.number().int(), format: z.enum(['pdf', 'pptx']) }).parse(request.params);
      const row = await one<{ file_id: string }>(
        db,
        "SELECT file_id FROM presentation_sources WHERE presentation_id = ? AND kind = 'google'",
        [id],
      );
      if (!row) return reply.code(404).send({ error: 'Keine Verknüpfung mit Google Slides' });
      let data: Buffer;
      try {
        data = await fetchGoogleExport(row.file_id, format);
      } catch (err) {
        if (err instanceof SourceError) return reply.code(422).send({ error: err.message });
        throw err;
      }
      if (format === 'pdf') {
        reply.header('X-Source-Hash', sha256(data));
        await exec(
          db,
          'UPDATE presentation_sources SET remote_hash = ?, checked_at = UTC_TIMESTAMP(3), error = NULL WHERE presentation_id = ?',
          [sha256(data), id],
        );
      }
      return reply
        .header('Cache-Control', 'no-store')
        .type(format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
        .send(data);
    },
  );

  /**
   * Ergebnis des Abgleichs anwenden (alles oder nichts). `baseHash` ist der Stand,
   * von dem der Browser ausging – hat inzwischen jemand anderes abgeglichen, 409.
   * Entfernt werden nur Bildfolien ohne Ergebnisse; die übrigen bleiben und werden gemeldet.
   */
  app.post('/api/presentations/:id/source/apply', { ...editBeforeBody, bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z
      .object({
        baseHash: z.string().length(64).nullable(),
        hash: z.string().length(64),
        replace: z.array(applyItem.extend({ slideId: z.number().int() })).max(300),
        /** Unveränderte Seiten: nur Kennung nachtragen (z. B. beim ersten Verknüpfen) */
        keys: z
          .array(z.object({ slideId: z.number().int(), sourceKey: z.string().max(100).nullable() }))
          .max(300)
          .default([]),
        insert: z
          .array(
            applyItem.extend({
              before: z.number().int().optional(),
              after: z.number().int().optional(),
              // In der Quelle ausgeblendet
              skipped: z.boolean().optional(),
            }),
          )
          .max(300),
        remove: z.array(z.number().int()).max(300),
        /** Quelle umsortiert: neue Reihenfolge aller Folien (`planSync.order`), vor Entfernen und Einfügen */
        order: z.array(z.number().int()).max(MAX_SLIDES_PER_PRESENTATION).nullable().default(null),
        /** PowerPoint: Name der abgeglichenen Datei – erst nach Erfolg gespeichert */
        name: z.string().trim().min(1).max(500).optional(),
        /**
         * Sichtbarkeit wie in der Quelle je zugeordneter Folie. Fehlt das Feld (älterer Client),
         * bleibt sie, wie sie ist – und ausgeblendete Folien werden nicht entfernt: ältere Clients
         * ließen ausgeblendete Seiten weg und hielten sie deshalb für gelöscht.
         */
        skipped: z
          .array(z.object({ slideId: z.number().int(), skipped: z.boolean() }))
          .max(1000)
          .optional(),
        /**
         * Prüfsummen unveränderter Seiten nachtragen (neue Berechnung aus der PPTX), ohne die Folie
         * anzufassen – nur angenommen, wenn das PDF bytegleich zum letzten Abgleich ist (`hash = baseHash`).
         */
        hashes: z
          .array(z.object({ slideId: z.number().int(), pageHash: z.string().length(64) }))
          .max(1000)
          .default([]),
        /** Notizen der Platzhalter (TakePart-Folien aus dem Add-in) – nur nicht leere, nur interaktive Folien */
        notes: z
          .array(z.object({ slideId: z.number().int(), notes: z.string().min(1).max(20000) }))
          .max(300)
          .default([]),
      })
      .parse(request.body);

    const fileName = body.name ? [...body.name].slice(0, 100).join('') : null;
    const live_ = await one<{ id: number }>(
      db,
      'SELECT id FROM runs WHERE presentation_id = ? AND ended_at IS NULL AND rehearsal = 0 LIMIT 1',
      [id],
    );
    if (live_) return reply.code(409).send({ error: 'Während einer Durchführung wird nicht abgeglichen – danach wieder' });

    const assets = new Set(
      (await query<{ public_id: string }>(db, 'SELECT public_id FROM assets WHERE presentation_id = ?', [id])).map((r) => r.public_id),
    );
    if (
      [...body.replace, ...body.insert].some((it) => !assets.has(it.asset) || (it.builds?.startImage && !assets.has(it.builds.startImage)))
    ) {
      return reply.code(400).send({ error: 'Unbekanntes Folienbild' });
    }

    const current = await one<{ synced_hash: string | null; kind: string }>(
      db,
      'SELECT synced_hash, kind FROM presentation_sources WHERE presentation_id = ?',
      [id],
    );
    if (!current) return reply.code(404).send({ error: 'Keine Verknüpfung' });
    if (current.synced_hash !== body.baseHash) {
      return reply.code(409).send({ error: 'Die Präsentation wurde gerade schon abgeglichen' });
    }
    const skippedNow = await loadSkipped(db, id);
    const skipChanges = (body.skipped ?? []).filter((c) => skippedNow.has(c.slideId) !== c.skipped);
    // Version nur, wenn sich an den Folien etwas ändert
    if (
      body.replace.length + body.insert.length + body.remove.length + body.keys.length + body.notes.length + skipChanges.length > 0 ||
      body.order
    ) {
      await snapshotVersion(db, id, current.kind === 'file' ? 'powerpoint' : 'google', touchOf(request));
    }

    type Result =
      | { kept: number[]; replaced: number; hidden: number; shown: number; review: number[]; overridden: number[] }
      | { error: string; status: number };
    const result = await transaction(db, async (conn: Conn): Promise<Result> => {
      // Erneut unter Sperre prüfen: zwei Editoren könnten gleichzeitig abgleichen
      const locked = await one<{ synced_hash: string | null }>(
        conn,
        'SELECT synced_hash FROM presentation_sources WHERE presentation_id = ? FOR UPDATE',
        [id],
      );
      if (!locked || locked.synced_hash !== body.baseHash) return { error: 'Die Präsentation wurde gerade schon abgeglichen', status: 409 };
      const rows = await query<{
        id: number;
        type: string;
        config: string;
        source_hash: string | null;
        source_key: string | null;
        notes: string | null;
      }>(
        conn,
        'SELECT id, type, config, source_hash, source_key, notes FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE',
        [id],
      );
      // Grenzen je Präsentation: am Ende gegen diesen Stand geprüft (geworfen rollt alles zurück)
      const before = await slideTotals(conn, id);
      const pageHashes = new Map(rows.map((r) => [r.id, r.source_hash]));
      const notesOf = new Map(rows.map((r) => [r.id, r.notes]));
      const images = new Map(rows.filter((r) => r.type === 'image').map((r) => [r.id, json<Record<string, unknown>>(r.config)]));
      // Interaktive Folien mit Platzhalter in der Quelle (aus dem Add-in): Kennung, Sichtbarkeit und
      // Entfernen wie Bildfolien – Kennung nur ihre eigene (`anchorKey`), entfernt nur verknüpfte
      const interactive = new Map(rows.filter((r) => r.type !== 'image').map((r) => [r.id, r.source_key]));
      if (
        body.replace.some((r) => !images.has(r.slideId)) ||
        body.keys.some((k) => !images.has(k.slideId) && !(interactive.has(k.slideId) && k.sourceKey === anchorKey(k.slideId))) ||
        (body.skipped ?? []).some((c) => !images.has(c.slideId) && !interactive.has(c.slideId)) ||
        body.remove.some((sid) => !images.has(sid) && !isAnchorKey(interactive.get(sid))) ||
        body.notes.some((n) => !interactive.has(n.slideId))
      ) {
        return { error: 'Die Folien haben sich inzwischen geändert – bitte erneut abgleichen', status: 409 };
      }
      // Vor jedem Schreiben: ein zurückgegebener Fehler bricht die Transaktion nicht ab
      if (body.order) {
        // Muss genau die vorhandenen Folien enthalten – sonst hat sich inzwischen etwas geändert
        const ids = new Set(rows.map((r) => r.id));
        if (body.order.length !== ids.size || new Set(body.order).size !== ids.size || body.order.some((sid) => !ids.has(sid))) {
          return { error: 'Die Folien haben sich inzwischen geändert – bitte erneut abgleichen', status: 409 };
        }
      }

      // PDF bytegleich zum letzten Abgleich: Keine Seite hat sich geändert – auch wenn die gespeicherte
      // Prüfsumme noch nach einem älteren Verfahren berechnet wurde
      const samePdf = body.baseHash !== null && body.hash === body.baseHash;
      let replaced = 0;
      const review: number[] = [];
      const overridden: number[] = [];
      for (const it of body.replace) {
        // Bytegleiche Seite („Jetzt abgleichen“ liest alles neu ein): Bild behalten, nur echte Änderungen schreiben
        // (nicht ohne gespeicherte Prüfsumme – „Folienbilder aktualisieren“ markiert so zum Neueinlesen)
        const samePage = (samePdf && !!pageHashes.get(it.slideId)) || pageHashes.get(it.slideId) === it.pageHash;
        const old = images.get(it.slideId)!;
        const manual = manualBuildsOutcome(old, it, samePage);
        if (manual === 'review') review.push(it.slideId);
        if (manual === 'replaced') overridden.push(it.slideId);
        const config = syncedImageConfig(old, it, samePage);
        if (!config) {
          // Bild und Animationen gleich – Notizen können sich trotzdem geändert haben (das PDF enthält sie nicht)
          const notesChanged = it.notes !== '' && it.notes !== (notesOf.get(it.slideId) ?? '');
          await exec(
            conn,
            `UPDATE slides SET source_key = ?, source_hash = COALESCE(?, source_hash), notes = IF(? = '', notes, ?),
               rev = rev + ? WHERE id = ?`,
            [it.sourceKey, it.pageHash, it.notes, it.notes, notesChanged ? 1 : 0, it.slideId],
          );
          if (notesChanged) replaced++;
          continue;
        }
        // Die Quelle (Google/PowerPoint) bestimmt die Notizen, sobald dort welche stehen
        await exec(
          conn,
          `UPDATE slides SET config = ?, source_key = ?, source_hash = ?, notes = IF(? = '', notes, ?), rev = rev + 1 WHERE id = ?`,
          [JSON.stringify(config), it.sourceKey, it.pageHash, it.notes, it.notes, it.slideId],
        );
        replaced++;
      }

      for (const k of body.keys) await exec(conn, 'UPDATE slides SET source_key = ? WHERE id = ?', [k.sourceKey, k.slideId]);
      for (const n of body.notes) {
        if ((notesOf.get(n.slideId) ?? '') === n.notes) continue;
        await exec(conn, 'UPDATE slides SET notes = ?, rev = rev + 1 WHERE id = ?', [n.notes, n.slideId]);
        replaced++;
      }
      if (samePdf) {
        for (const h of body.hashes) {
          if (images.has(h.slideId) && pageHashes.get(h.slideId)) {
            await exec(conn, 'UPDATE slides SET source_hash = ? WHERE id = ?', [h.pageHash, h.slideId]);
          }
        }
      }
      for (const c of skipChanges) {
        await exec(conn, 'UPDATE slides SET skipped = ?, rev = rev + 1 WHERE id = ?', [c.skipped ? 1 : 0, c.slideId]);
      }

      // Löschen nur ohne Ergebnisse
      const withResults = new Set(
        body.remove.length === 0
          ? []
          : (
              await query<{ slide_id: number }>(
                conn,
                `SELECT slide_id FROM run_notes WHERE slide_id IN (?)
                 UNION SELECT slide_id FROM responses WHERE slide_id IN (?)
                 UNION SELECT slide_id FROM posts WHERE slide_id IN (?)
                 UNION SELECT slide_id FROM board_places WHERE slide_id IN (?)`,
                [body.remove, body.remove, body.remove, body.remove],
              )
            ).map((r) => r.slide_id),
      );
      // Älterer Client ohne Sichtbarkeit: ausgeblendete Folien nie entfernen (siehe `skipped`)
      const drop = body.remove.filter((sid) => !withResults.has(sid) && (body.skipped !== undefined || !skippedNow.has(sid)));
      if (drop.length > 0) {
        // Abschnitte gehen an die nächste verbleibende Folie, statt mit der Google-Seite zu verschwinden
        await keepSections(conn, id, drop);
        await exec(conn, 'DELETE FROM slides WHERE id IN (?)', [drop]);
      }

      const order = (body.order ?? rows.map((r) => r.id)).filter((sid) => !drop.includes(sid));
      const lastAfter = new Map<number, number>();
      for (const it of body.insert) {
        const created = await insertSlide(
          conn,
          id,
          0,
          'image',
          { asset: it.asset, width: it.width, height: it.height, title: it.title.trim().slice(0, 200), builds: it.builds },
          it.notes,
          undefined,
          null,
          it.skipped ?? false,
        );
        const newId = created.insertId;
        await exec(conn, 'UPDATE slides SET source_key = ?, source_hash = ? WHERE id = ?', [it.sourceKey, it.pageHash, newId]);
        let at = order.length;
        if (it.before !== undefined && order.includes(it.before)) at = order.indexOf(it.before);
        else if (it.after !== undefined && order.includes(it.after)) {
          // Mehrere Seiten hinter derselben Folie bleiben in ihrer Reihenfolge
          const anchor = lastAfter.get(it.after) ?? it.after;
          at = order.indexOf(anchor) + 1;
          lastAfter.set(it.after, newId);
        }
        order.splice(at, 0, newId);
      }
      await renumber(conn, order);
      await ensureNotGrown(conn, id, before);
      await exec(
        conn,
        `UPDATE presentation_sources SET synced_hash = ?, synced_at = UTC_TIMESTAMP(3), error = NULL,
           file_id = IF(kind = 'file' AND ? IS NOT NULL, ?, file_id) WHERE presentation_id = ?`,
        [body.hash, fileName, fileName, id],
      );
      return {
        kept: [...withResults],
        replaced,
        hidden: skipChanges.filter((c) => c.skipped).length,
        shown: skipChanges.filter((c) => !c.skipped).length,
        review,
        overridden,
      };
    });
    if ('error' in result) return reply.code(result.status).send({ error: result.error });
    // Nur Sichtbarkeit geprüft und nichts geändert (Google, PDF gleich): kein Hinweis an Editoren/Durchführungen
    const nothing =
      body.hash === body.baseHash &&
      body.replace.length + body.insert.length + body.remove.length + body.keys.length + skipChanges.length === 0 &&
      !body.order;
    if (!nothing) await touchPresentation(db, live, edits, id, touchOf(request), { structure: true, source: true });
    return {
      ok: true,
      kept: result.kept,
      replaced: result.replaced,
      hidden: result.hidden,
      shown: result.shown,
      /** Eigene Animationen behalten, aber das Bild ist neu – bitte prüfen */
      review: result.review,
      /** Eigene Animationen durch die der Quelle ersetzt */
      overridden: result.overridden,
      source: await sourceInfo(db, id),
    };
  });
}
