import { hasDownloads } from '@slides/shared';
import {
  batchSlides,
  buildsConfig,
  CREATABLE_SLIDE_TYPES,
  defaultConfig,
  parseConfig,
  resolveTemplate,
  scheduleInput,
  templateSlides,
  type SlideSchedule,
  type SlideConfigs,
  type SlideType,
} from '@slides/shared';
import type { FastifyInstance } from 'fastify';
import { z, ZodError } from 'zod';
import { clearAssetCache, copyAssets, deleteOrphanAssets, imageAssetIds, withAssetIds } from './assets.ts';
import {
  checkedDownloadFiles,
  clearFileCache,
  copyFiles,
  deleteOrphanFiles,
  downloadFileIds,
  MAX_PRESENTATION_FILE_BYTES,
  withFileIds,
} from './files.ts';
import { accessOf, hasAccess, ownsBrand, requireAccess, requireAccessBeforeBody, type Role } from './access.ts';
import { accountOf, requireHost } from './auth.ts';
import { BRAND_COLUMNS, brandView, type BrandRow } from './brands.ts';
import { exec, json, one, query, transaction, type Conn, type Db } from './db.ts';
import { parseRejoinHint, rejoinHintSchema, sameValue, mergeConfig, markBuildsOrigin, onNewImage, pruneTaskTargets, TRASH_DAYS, type BuildsConfig } from '@slides/shared';
import { DEMO_TITLE, insertDemoSlides } from './demo.ts';
import type { LiveHub } from './live.ts';
import { touchOf, touchPresentation, type EditHub } from './editing.ts';
import { snapshotVersion } from './versions.ts';
import { sourceInfo } from './google.ts';
import { loadSlides } from './snapshot.ts';
import { loadSchedule, SCHEDULE_COLUMNS, scheduleFromRow, scheduleValues, type ScheduleRow } from './schedule.ts';
import { applySections, keepSections, loadSections, sectionChanges } from './sections.ts';
import { loadSkipped } from './skipped.ts';
import { contentBytes, ensureFits, ensureRoom, renumber } from './slideLimits.ts';

const idParam = z.object({ id: z.coerce.number().int() });

/** Vorlage für eine neue Präsentation: Begrüßung mit Code, die beiden Satz-Spiele, Q&A, Feedback. */
export async function insertSlide(
  conn: Conn,
  presentationId: number,
  position: number,
  type: SlideType,
  config: unknown,
  notes: string | null = null,
  schedule?: SlideSchedule,
  /** Abschnitt, der an dieser Folie beginnt */
  section: string | null = null,
  /** Ausgeblendet (beim Blättern übersprungen) */
  skipped = false,
) {
  const parsed = parseConfig(type, config);
  return exec(
    conn,
    `INSERT INTO slides (presentation_id, position, type, config, notes, ${SCHEDULE_COLUMNS}, section, skipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [presentationId, position, type, JSON.stringify(parsed), notes || null, ...scheduleValues(schedule), section, skipped ? 1 : 0],
  );
}

/** Abbruch beim Einfügen (Transaktion rollt zurück) */
class PasteError extends Error {}

const notesInput = z.string().max(20000);

/** Was der Editor von einer Folie bearbeitet (Antwort auf PATCH, auch im Konflikt) */
interface SlideState {
  config: Record<string, unknown>;
  notes: string;
  schedule: SlideSchedule;
  rev: number;
}

/** Endgültig löschen: alles hängt per Fremdschlüssel daran (Folien, Bilder, Dateien, Durchführungen, Versionen) */
export async function purgePresentation(db: Db, id: number) {
  await exec(db, 'DELETE FROM presentations WHERE id = ? AND deleted_at IS NOT NULL', [id]);
  clearFileCache();
  clearAssetCache();
}

/** Hintergrund: Papierkorb nach TRASH_DAYS leeren – liefert die Anzahl */
export async function purgeTrash(db: Db): Promise<number> {
  const result = await exec(db, `DELETE FROM presentations WHERE deleted_at < UTC_TIMESTAMP(3) - INTERVAL ${TRASH_DAYS} DAY`);
  if (result.affectedRows > 0) {
    clearFileCache();
    clearAssetCache();
  }
  return result.affectedRows;
}

export function presentationRoutes(app: FastifyInstance, db: Db, live: LiveHub, edits: EditHub) {
  const host = { preHandler: requireHost(db) };
  const viewPresentation = requireAccess(db, 'presentation', 'view');
  const ownPresentation = requireAccess(db, 'presentation', 'edit');
  const ownSlide = requireAccess(db, 'slide', 'edit');
  /** Für Routen mit großem `bodyLimit`: Anmeldung vor dem Body, je Route eine eigene Liste */
  const editBeforeBody = () => requireAccessBeforeBody(db, 'presentation', 'edit');

  /** Laufende Durchführungen und offene Editoren über Folienänderungen informieren. */
  const touch = (request: import('fastify').FastifyRequest, presentationId: number, change: Parameters<typeof touchPresentation>[5] = {}) =>
    touchPresentation(db, live, edits, presentationId, touchOf(request), change);

  /**
   * Nicht mehr verwendete Bilder und Dateien der Präsentation nach dem Löschen von
   * Folien aufräumen – ohne darauf zu warten: Das Löschen großer Blobs (Dateien bis
   * 15 MB) hielte sonst die Antwort auf. Scheitert es, holt es der Lauf alle sechs
   * Stunden nach (`app.ts`).
   */
  const cleanupLater = (request: import('fastify').FastifyRequest, presentationId: number) => {
    void (async () => {
      await deleteOrphanAssets(db, presentationId);
      await deleteOrphanFiles(db, presentationId);
    })().catch((err: unknown) => request.log.warn({ err, presentationId }, 'Aufräumen nach dem Löschen fehlgeschlagen'));
  };

  app.get('/api/presentations', host, async (request) => {
    const rows = await query<{
      id: number;
      title: string;
      brand_name: string | null;
      updated_at: Date;
      slides: number;
      runs: number;
      live_run: number | null;
      live_code: string | null;
      rehearsal_run: number | null;
      owner_id: number;
      owner_name: string;
      role: Exclude<Role, 'owner'> | null;
      shared_with: number;
      archived: number;
    }>(
      db,
      `SELECT p.id, p.title, p.updated_at, (SELECT b.name FROM brands b WHERE b.id = p.brand_id) AS brand_name,
              (SELECT COUNT(*) FROM slides s WHERE s.presentation_id = p.id) AS slides,
              (SELECT COUNT(*) FROM runs r WHERE r.presentation_id = p.id AND r.rehearsal = 0) AS runs,
              (SELECT r.id FROM runs r WHERE r.presentation_id = p.id AND r.ended_at IS NULL AND r.rehearsal = 0 LIMIT 1) AS live_run,
              (SELECT r.code FROM runs r WHERE r.presentation_id = p.id AND r.ended_at IS NULL AND r.rehearsal = 0 LIMIT 1) AS live_code,
              (SELECT r.id FROM runs r WHERE r.presentation_id = p.id AND r.ended_at IS NULL AND r.rehearsal = 1 LIMIT 1) AS rehearsal_run,
              p.user_id AS owner_id, u.username AS owner_name, sh.role,
              (SELECT COUNT(*) FROM presentation_shares s2 WHERE s2.presentation_id = p.id) AS shared_with,
              EXISTS (SELECT 1 FROM presentation_archive a WHERE a.presentation_id = p.id AND a.user_id = ?) AS archived
         FROM presentations p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN presentation_shares sh ON sh.presentation_id = p.id AND sh.user_id = ?
        WHERE (p.user_id = ? OR sh.user_id IS NOT NULL) AND p.deleted_at IS NULL
        ORDER BY p.updated_at DESC`,
      [accountOf(request).id, accountOf(request).id, accountOf(request).id],
    );
    const me = accountOf(request).id;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      brandName: r.brand_name,
      updatedAt: r.updated_at,
      slides: Number(r.slides),
      runs: Number(r.runs),
      liveRun: r.live_run ? { id: r.live_run, code: r.live_code } : null,
      rehearsalRun: r.rehearsal_run ? { id: r.rehearsal_run } : null,
      role: (r.owner_id === me ? 'owner' : r.role) as Role,
      ownerName: r.owner_id === me ? null : r.owner_name,
      // Für den Eigentümer: mit wie vielen Konten geteilt
      sharedWith: r.owner_id === me ? Number(r.shared_with) : 0,
      // Archiv gilt je Konto – nur für die eigene Liste
      archived: !!Number(r.archived),
    }));
  });

  /** Papierkorb: eigene gelöschte Präsentationen (nur der Eigentümer sieht sie) */
  app.get('/api/presentations/trash', host, async (request) => {
    const rows = await query<{ id: number; title: string; deleted_at: Date; slides: number; runs: number }>(
      db,
      `SELECT p.id, p.title, p.deleted_at,
              (SELECT COUNT(*) FROM slides s WHERE s.presentation_id = p.id) AS slides,
              (SELECT COUNT(*) FROM runs r WHERE r.presentation_id = p.id AND r.rehearsal = 0) AS runs
         FROM presentations p
        WHERE p.user_id = ? AND p.deleted_at IS NOT NULL
        ORDER BY p.deleted_at DESC`,
      [accountOf(request).id],
    );
    return rows.map((r) => ({ id: r.id, title: r.title, deletedAt: r.deleted_at, slides: Number(r.slides), runs: Number(r.runs) }));
  });

  /** Archivieren bzw. zurückholen – je Konto, auch für geteilte Präsentationen (Ansehen genügt) */
  app.put('/api/presentations/:id/archived', requireAccess(db, 'presentation', 'view'), async (request) => {
    const { id } = idParam.parse(request.params);
    const { archived } = z.object({ archived: z.boolean() }).parse(request.body);
    const me = accountOf(request).id;
    if (archived) await exec(db, 'INSERT IGNORE INTO presentation_archive (user_id, presentation_id) VALUES (?, ?)', [me, id]);
    else await exec(db, 'DELETE FROM presentation_archive WHERE user_id = ? AND presentation_id = ?', [me, id]);
    return { ok: true };
  });

  /** Aus dem Papierkorb zurückholen – Durchführungen bleiben beendet */
  app.post('/api/presentations/:id/restore', requireAccess(db, 'presentation', 'owner', 'id', true), async (request) => {
    const { id } = idParam.parse(request.params);
    // updated_at nicht anfassen: „geändert“ und die Reihenfolge der Liste bleiben
    await exec(db, 'UPDATE presentations SET deleted_at = NULL, updated_at = updated_at WHERE id = ?', [id]);
    return { ok: true };
  });

  /** Endgültig löschen – nur aus dem Papierkorb */
  app.delete('/api/presentations/:id/purge', requireAccess(db, 'presentation', 'owner', 'id', true), async (request) => {
    const { id } = idParam.parse(request.params);
    await purgePresentation(db, id);
    return { ok: true };
  });

  app.post('/api/presentations', host, async (request, reply) => {
    const body = z
      .object({
        title: z.string().trim().min(1).max(200),
        /** Alt: `true` = Workshop-Gerüst (früher „Mit Startfolien“) */
        template: z.boolean().optional(),
        /** Vorlage aus der Galerie (`TEMPLATES`), `leer` = ohne Folien; hat Vorrang vor `template` */
        templateId: z.string().max(40).optional(),
      })
      .parse(request.body);
    const template = resolveTemplate(body);
    if (template === undefined) return reply.code(400).send({ error: 'Unbekannte Vorlage' });
    const slides = template ? templateSlides(template) : [];
    const id = await transaction(db, async (conn) => {
      const result = await exec(conn, 'INSERT INTO presentations (user_id, title) VALUES (?, ?)', [accountOf(request).id, body.title]);
      for (const [i, s] of slides.entries()) await insertSlide(conn, result.insertId, i, s.type, s.config, s.notes, s.schedule);
      return result.insertId;
    });
    return { id };
  });

  /** Neue Präsentation mit dem Demo-Foliensatz (alle Funktionen). */
  app.post('/api/presentations/demo', host, async (request) => {
    const id = await transaction(db, async (conn) => {
      const result = await exec(conn, 'INSERT INTO presentations (user_id, title) VALUES (?, ?)', [accountOf(request).id, DEMO_TITLE]);
      await insertDemoSlides(conn, result.insertId);
      return result.insertId;
    });
    return { id };
  });

  /** Demo-Folien in eine leere Präsentation laden. */
  app.post('/api/presentations/:id/demo-slides', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const pres = await one<{ id: number }>(db, 'SELECT id FROM presentations WHERE id = ?', [id]);
    if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });
    const added = await transaction(db, async (conn) => {
      const count = await one<{ n: number }>(conn, 'SELECT COUNT(*) AS n FROM slides WHERE presentation_id = ? FOR UPDATE', [id]);
      if (Number(count?.n ?? 0) > 0) return false;
      await insertDemoSlides(conn, id);
      return true;
    });
    if (!added) return reply.code(409).send({ error: 'Die Präsentation hat schon Folien' });
    await touch(request, id, { structure: true });
    return { ok: true };
  });

  app.get('/api/presentations/:id', viewPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const pres = await one<
      BrandRow & {
        id: number;
        title: string;
        updated_at: Date;
        share_slides: number;
        target_minutes: number | null;
        rejoin_hint: string | null;
        anonymous: number;
      }
    >(
      db,
      `SELECT p.id, p.title, p.updated_at, p.share_slides, p.target_minutes, p.rejoin_hint, p.anonymous, ${BRAND_COLUMNS}
         FROM presentations p LEFT JOIN brands b ON b.id = p.brand_id WHERE p.id = ?`,
      [id],
    );
    if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });
    const liveRun = await one<{ id: number; code: string }>(
      db,
      'SELECT id, code FROM runs WHERE presentation_id = ? AND ended_at IS NULL AND rehearsal = 0 LIMIT 1',
      [id],
    );
    const rehearsalRun = await one<{ id: number; code: string }>(
      db,
      'SELECT id, code FROM runs WHERE presentation_id = ? AND ended_at IS NULL AND rehearsal = 1 LIMIT 1',
      [id],
    );
    return {
      id: pres.id,
      title: pres.title,
      brandId: pres.brand_id,
      brand: brandView(pres),
      shareSlides: !!pres.share_slides,
      targetMinutes: pres.target_minutes,
      rejoinHint: parseRejoinHint(pres.rejoin_hint ? json(pres.rejoin_hint) : null),
      anonymous: !!pres.anonymous,
      updatedAt: pres.updated_at,
      slides: await loadSlides(db, id),
      // Sprechernotizen nur hier (Host) – nie in Beamer- oder Teilnehmer-Ansichten
      notes: Object.fromEntries(
        (
          await query<{ id: number; notes: string }>(db, 'SELECT id, notes FROM slides WHERE presentation_id = ? AND notes IS NOT NULL', [
            id,
          ])
        ).map((r) => [r.id, r.notes]),
      ),
      // Ablaufplan (Soll-Dauer, Phasen, Auto-Start) – ebenfalls nur für den Host
      schedule: Object.fromEntries(await loadSchedule(db, id)),
      // Abschnitte der Folienliste (Titel an der ersten Folie) – nur Editor und Steuerpult
      sections: Object.fromEntries(await loadSections(db, id)),
      // Ausgeblendete Folien (beim Blättern übersprungen) – nur Editor und Steuerpult
      skipped: [...(await loadSkipped(db, id))],
      // Änderungszähler je Folie – zeigt dem Editor, welche Folien sich beim Neuladen geändert haben
      revs: Object.fromEntries(
        (await query<{ id: number; rev: number }>(db, 'SELECT id, rev FROM slides WHERE presentation_id = ?', [id])).map((r) => [
          r.id,
          Number(r.rev),
        ]),
      ),
      // Google-Kennung und Prüfsumme je Bildfolie (Abgleich mit Google Slides)
      sources: Object.fromEntries(
        (
          await query<{ id: number; source_key: string | null; source_hash: string | null }>(
            db,
            'SELECT id, source_key, source_hash FROM slides WHERE presentation_id = ? AND (source_key IS NOT NULL OR source_hash IS NOT NULL)',
            [id],
          )
        ).map((r) => [r.id, { key: r.source_key, hash: r.source_hash }]),
      ),
      role: accessOf(request).role,
      ownerName:
        accessOf(request).role === 'owner'
          ? null
          : ((await one<{ username: string }>(db, 'SELECT username FROM users WHERE id = ?', [accessOf(request).ownerId]))?.username ??
            null),
      source: await sourceInfo(db, id),
      liveRun: liveRun ?? null,
      rehearsalRun: rehearsalRun ?? null,
    };
  });

  app.patch('/api/presentations/:id', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        brandId: z.number().int().nullable().optional(),
        shareSlides: z.boolean().optional(),
        targetMinutes: z.number().int().min(1).max(600).nullable().optional(),
        rejoinHint: rejoinHintSchema.optional(),
        anonymous: z.boolean().optional(),
      })
      .parse(request.body);
    // Brandings gehören dem Konto des Eigentümers – nur er wählt sie aus
    if (body.brandId !== undefined && accessOf(request).role !== 'owner') {
      return reply.code(403).send({ error: 'Das Branding legt fest, wem die Präsentation gehört' });
    }
    if (body.brandId && !(await ownsBrand(db, body.brandId, accountOf(request).id))) {
      return reply.code(404).send({ error: 'Branding nicht gefunden' });
    }
    if (body.shareSlides !== undefined)
      await exec(db, 'UPDATE presentations SET share_slides = ? WHERE id = ?', [body.shareSlides ? 1 : 0, id]);
    if (body.targetMinutes !== undefined)
      await exec(db, 'UPDATE presentations SET target_minutes = ? WHERE id = ?', [body.targetMinutes, id]);
    if (body.rejoinHint !== undefined)
      await exec(db, 'UPDATE presentations SET rejoin_hint = ? WHERE id = ?', [JSON.stringify(body.rejoinHint), id]);
    if (body.anonymous !== undefined)
      await exec(db, 'UPDATE presentations SET anonymous = ? WHERE id = ?', [body.anonymous ? 1 : 0, id]);
    if (body.title !== undefined) await exec(db, 'UPDATE presentations SET title = ? WHERE id = ?', [body.title, id]);
    if (body.brandId !== undefined) await exec(db, 'UPDATE presentations SET brand_id = ? WHERE id = ?', [body.brandId, id]);
    await touch(request, id, { slides: [] });
    return { ok: true };
  });

  /**
   * In den Papierkorb: Ab jetzt gibt es die Präsentation für keine Route mehr (`accessTo`, öffentliche
   * Links, Bilder, Dateien). Offene Durchführungen und Probeläufe enden wie mit „Beenden“ –
   * Wiederherstellen öffnet sie nicht wieder. Endgültig weg nach TRASH_DAYS (`purgeTrash`).
   */
  app.delete('/api/presentations/:id', requireAccess(db, 'presentation', 'owner'), async (request) => {
    const { id } = idParam.parse(request.params);
    const open = await query<{ id: number }>(db, 'SELECT id FROM runs WHERE presentation_id = ? AND ended_at IS NULL', [id]);
    await transaction(db, async (conn) => {
      await exec(conn, 'UPDATE runs SET ended_at = UTC_TIMESTAMP(3), code = NULL WHERE presentation_id = ? AND ended_at IS NULL', [id]);
      await exec(conn, 'UPDATE presentations SET deleted_at = UTC_TIMESTAMP(3), updated_at = updated_at WHERE id = ?', [id]);
    });
    for (const r of open) live.end(r.id);
    edits.revoke(id);
    clearFileCache();
    clearAssetCache();
    return { ok: true, purgeInDays: TRASH_DAYS };
  });

  // Auch mit Leserecht: die Kopie gehört dem eigenen Konto
  app.post('/api/presentations/:id/duplicate', requireAccess(db, 'presentation', 'duplicate'), async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const pres = await one<{
      title: string;
      brand_id: number | null;
      share_slides: number;
      target_minutes: number | null;
      rejoin_hint: string | null;
      anonymous: number;
    }>(
      db,
      'SELECT title, brand_id, share_slides, target_minutes, rejoin_hint, anonymous FROM presentations WHERE id = ?',
      [id],
    );
    if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });
    const slides = await loadSlides(db, id);
    const notes = new Map(
      (await query<{ id: number; notes: string | null }>(db, 'SELECT id, notes FROM slides WHERE presentation_id = ?', [id])).map((r) => [
        r.id,
        r.notes,
      ]),
    );
    const schedule = await loadSchedule(db, id);
    const sections = await loadSections(db, id);
    const skipped = await loadSkipped(db, id);
    ensureFits(slides.map((s) => ({ config: s.config, notes: notes.get(s.id) })));
    const newId = await transaction(db, async (conn) => {
      const result = await exec(
        conn,
        'INSERT INTO presentations (user_id, title, brand_id, share_slides, target_minutes, rejoin_hint, anonymous) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          accountOf(request).id,
          `${pres.title} (Kopie)`.slice(0, 200),
          // Fremde Brandings bleiben im Konto ihres Eigentümers
          accessOf(request).role === 'owner' ? pres.brand_id : null,
          pres.share_slides,
          pres.target_minutes,
          pres.rejoin_hint,
          pres.anonymous,
        ],
      );
      // Eigene Kopien der Bilder: die Kennungen sind zugleich Zugriffsrechte und sollen nicht geteilt werden.
      const assetMap = await copyAssets(
        conn,
        id,
        result.insertId,
        slides.flatMap((s) => (s.type === 'image' ? imageAssetIds(s.config) : [])),
      );
      // Dateien ebenfalls mit eigenen Kennungen
      const fileMap = await copyFiles(
        conn,
        id,
        result.insertId,
        slides.flatMap((s) => (hasDownloads(s) ? downloadFileIds(s.config) : [])),
      );
      for (const [i, s] of slides.entries()) {
        const config =
          s.type === 'image'
            ? withAssetIds(s.config, (id) => assetMap.get(id) ?? id)
            : hasDownloads(s)
              ? withFileIds(s.config, (id) => fileMap.get(id))
              : s.config;
        await insertSlide(
          conn,
          result.insertId,
          i,
          s.type,
          config,
          notes.get(s.id) ?? null,
          schedule.get(s.id),
          sections.get(s.id),
          skipped.has(s.id),
        );
      }
      return result.insertId;
    });
    return { id: newId };
  });

  app.post('/api/presentations/:id/slides', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z
      .object({ type: z.enum(CREATABLE_SLIDE_TYPES), afterId: z.number().int().nullable().default(null), config: z.unknown().optional() })
      .parse(request.body);
    const pres = await one<{ id: number }>(db, 'SELECT id FROM presentations WHERE id = ?', [id]);
    if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });

    const slideId = await transaction(db, async (conn) => {
      const slides = await query<{ id: number }>(conn, 'SELECT id FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE', [
        id,
      ]);
      const ids = slides.map((s) => s.id);
      const at = body.afterId === null ? ids.length : ids.indexOf(body.afterId) + 1 || ids.length;
      // Neue Folien bringen keine Dateien mit – die kommen über das Formular (Hochladen, dann PATCH)
      const config = hasDownloads(body) ? { ...(body.config as object), files: [] } : (body.config ?? defaultConfig(body.type));
      await ensureRoom(conn, id, 1, contentBytes(config, null));
      const result = await insertSlide(conn, id, at, body.type, config);
      ids.splice(at, 0, result.insertId);
      await renumber(conn, ids);
      return result.insertId;
    });
    await touch(request, id, { structure: true });
    return { id: slideId };
  });

  /**
   * Mehrere Folien auf einmal hinter `afterId` einfügen (Übungsbausteine, eigene
   * Bausteine) – alle oder keine. Importierte Bild-Folien sind hier nicht erlaubt.
   */
  app.post('/api/presentations/:id/slides/batch', { ...editBeforeBody(), bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z.object({ afterId: z.number().int().nullable().default(null), slides: batchSlides }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Ungültige Eingabe' });
    let parsed: { type: SlideType; config: unknown; notes: string; schedule?: SlideSchedule }[];
    try {
      parsed = body.data.slides.map((s) => ({
        type: s.type,
        // Bausteine bringen keine Dateien mit (die gehören einer anderen Präsentation)
        config: parseConfig(s.type, hasDownloads(s) ? { ...(s.config as object), files: [] } : (s.config ?? {})),
        notes: s.notes,
        schedule: s.schedule,
      }));
    } catch (err) {
      const message = err instanceof ZodError ? err.issues[0]?.message : err instanceof Error ? err.message : null;
      return reply.code(400).send({ error: message || 'Ungültige Folie' });
    }
    const created = await transaction(db, async (conn) => {
      const ids = (
        await query<{ id: number }>(conn, 'SELECT id FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE', [id])
      ).map((s) => s.id);
      await ensureRoom(
        conn,
        id,
        parsed.length,
        parsed.reduce((sum, s) => sum + contentBytes(s.config, s.notes), 0),
      );
      let at = body.data.afterId === null ? ids.length : ids.indexOf(body.data.afterId) + 1 || ids.length;
      const newIds: number[] = [];
      for (const s of parsed) {
        const result = await insertSlide(conn, id, 0, s.type, s.config, s.notes, s.schedule);
        ids.splice(at++, 0, result.insertId);
        newIds.push(result.insertId);
      }
      await renumber(conn, ids);
      return newIds;
    });
    await touch(request, id, { structure: true });
    return { ids: created };
  });

  /**
   * Folie ändern. Für paralleles Bearbeiten schickt der Editor zu jedem Feld den
   * Stand mit, auf dem seine Änderung beruht (`baseConfig`, `baseNotes`,
   * `baseSchedule`). Hat inzwischen jemand anderes gespeichert, werden Änderungen
   * an verschiedenen Feldern zusammengeführt; widersprechen sie sich, antwortet
   * die Route mit 409 und dem aktuellen Stand – nichts wird still überschrieben.
   * Ohne Basis (ältere Aufrufer) gilt wie bisher „letzte Änderung gewinnt“.
   */
  app.patch('/api/slides/:id', ownSlide, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const parsedBody = z
      .object({
        config: z.unknown().optional(),
        baseConfig: z.record(z.string(), z.unknown()).optional(),
        notes: notesInput.optional(),
        baseNotes: notesInput.optional(),
        baseSchedule: z
          .object({ plannedMinutes: z.number().nullable(), phases: z.array(z.unknown()), autoCountdown: z.boolean() })
          .optional(),
      })
      .and(scheduleInput)
      .safeParse(request.body);
    if (!parsedBody.success) return reply.code(400).send({ error: parsedBody.error.issues[0]?.message || 'Ungültige Eingabe' });
    const body = parsedBody.data;

    type Outcome =
      | { kind: 'missing' }
      | { kind: 'invalid'; message: string }
      | { kind: 'conflict'; fields: string[]; current: SlideState }
      | { kind: 'ok'; state: SlideState; merged: boolean };

    const outcome = await transaction(db, async (conn): Promise<Outcome> => {
      const row = await one<ScheduleRow & { presentation_id: number; type: SlideType; config: string; notes: string | null; rev: number }>(
        conn,
        `SELECT presentation_id, type, config, notes, rev, ${SCHEDULE_COLUMNS} FROM slides WHERE id = ? FOR UPDATE`,
        [id],
      );
      if (!row) return { kind: 'missing' };
      const current: SlideState = {
        config: json<Record<string, unknown>>(row.config),
        notes: row.notes ?? '',
        schedule: scheduleFromRow(row),
        rev: Number(row.rev),
      };
      const conflicts: string[] = [];
      let merged = false;

      let config = current.config;
      if (body.config !== undefined) {
        let mine: Record<string, unknown>;
        try {
          mine = parseConfig(row.type, body.config) as Record<string, unknown>;
        } catch (err) {
          const message = err instanceof ZodError ? err.issues[0]?.message : err instanceof Error ? err.message : null;
          return { kind: 'invalid', message: message || 'Ungültige Eingabe' };
        }
        config = mine;
        if (body.baseConfig && !sameValue(body.baseConfig, current.config) && !sameValue(mine, current.config)) {
          const m = mergeConfig(body.baseConfig, mine, current.config);
          if (m.conflicts.length > 0) conflicts.push(...m.conflicts.map((k) => `config.${k}`));
          else {
            try {
              config = parseConfig(row.type, m.merged) as Record<string, unknown>;
              merged = true;
            } catch {
              conflicts.push('config');
            }
          }
        }
        // Das Bild einer importierten Folie lässt sich nicht gegen ein fremdes tauschen.
        if (row.type === 'image' && config.asset !== current.config.asset) {
          return { kind: 'invalid', message: 'Das Folienbild kann nicht geändert werden' };
        }
        // Neue oder umgebaute Animationen sind eigene – der Abgleich mit der Quelle verwirft sie dann nicht
        if (row.type === 'image') config = markBuildsOrigin(current.config, config);
        // Datei-Folien: nur Dateien dieser Präsentation, Name und Größe aus der Datei
        if (hasDownloads(row)) {
          const files = await checkedDownloadFiles(conn, row.presentation_id, (config as SlideConfigs['download']).files);
          if (!files) return { kind: 'invalid', message: 'Diese Datei gibt es nicht (mehr) – bitte erneut hochladen' };
          config = { ...config, files };
          // Aufgaben-Folie: Ziele nur für vorhandene Dateien/Links (sonst gälte ein später gleicher Schlüssel)
          if (row.type === 'tasks') config = { ...config, targets: pruneTaskTargets(config as SlideConfigs['tasks']) };
        }
      }

      const notes = body.notes ?? current.notes;
      if (body.notes !== undefined && body.baseNotes !== undefined && body.baseNotes !== current.notes && body.notes !== current.notes) {
        conflicts.push('notes');
      }

      const schedule = {
        plannedMinutes: body.plannedMinutes !== undefined ? body.plannedMinutes : current.schedule.plannedMinutes,
        phases: body.phases ?? current.schedule.phases,
        autoCountdown: body.autoCountdown ?? current.schedule.autoCountdown,
      };
      if (body.baseSchedule) {
        for (const key of ['plannedMinutes', 'phases', 'autoCountdown'] as const) {
          if (body[key] === undefined) continue;
          if (!sameValue(body.baseSchedule[key], current.schedule[key]) && !sameValue(schedule[key], current.schedule[key])) {
            conflicts.push(key);
          }
        }
      }

      if (conflicts.length > 0) return { kind: 'conflict', fields: conflicts, current };

      const changed = !sameValue(config, current.config) || notes !== current.notes || !sameValue(schedule, current.schedule);
      if (!changed) return { kind: 'ok', state: current, merged };
      // Nur wenn die Folie wächst – kleiner machen geht immer (auch über der Grenze)
      const grown = contentBytes(config, notes) - contentBytes(current.config, current.notes);
      if (grown > 0) await ensureRoom(conn, row.presentation_id, 0, grown);
      await exec(
        conn,
        `UPDATE slides SET config = ?, notes = ?, planned_minutes = ?, phases = ?, auto_countdown = ?, rev = rev + 1 WHERE id = ?`,
        [JSON.stringify(config), notes || null, ...scheduleValues(schedule), id],
      );
      return { kind: 'ok', state: { config, notes, schedule, rev: current.rev + 1 }, merged };
    });

    if (outcome.kind === 'missing') return reply.code(404).send({ error: 'Folie nicht gefunden' });
    if (outcome.kind === 'invalid') return reply.code(400).send({ error: outcome.message });
    if (outcome.kind === 'conflict') {
      return reply.code(409).send({
        error: 'Diese Folie wurde gerade von jemand anderem geändert',
        fields: outcome.fields,
        current: outcome.current,
      });
    }
    await touch(request, accessOf(request).presentationId, { slides: [id] });
    const { state } = outcome;
    return {
      ...state,
      merged: outcome.merged,
      // Für ältere Aufrufer wie bisher
      plannedMinutes: state.schedule.plannedMinutes,
      phases: state.schedule.phases,
      autoCountdown: state.schedule.autoCountdown,
    };
  });

  /**
   * Folie löschen. Mit `?undo=1` (Editor: Rückgängig statt Rückfrage) vorher eine
   * Version sichern – aus ihr stellt `…/versions/:vid/slides/:sid/restore` die Folie
   * mit alter ID samt Bildern wieder her – und Folien mit Ergebnissen echter
   * Durchführungen nur nach `dropResults=1` löschen (die Ergebnisse kommen nicht zurück).
   * Mit `version=0` entsteht keine Version (weitere Folien desselben Rückgängig-Schritts).
   */
  app.delete('/api/slides/:id', ownSlide, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const opts = z
      .object({ undo: z.literal('1').optional(), dropResults: z.literal('1').optional(), version: z.enum(['0', '1']).default('1') })
      .parse(request.query ?? {});
    const slide = await one<{ presentation_id: number }>(db, 'SELECT presentation_id FROM slides WHERE id = ?', [id]);
    if (!slide) return { ok: true, versionId: null };
    let versionId: number | null = null;
    if (opts.undo) {
      if (!opts.dropResults) {
        const results = await one<{ n: number; open: number | null }>(
          db,
          `SELECT COUNT(*) AS n, MAX(r.ended_at IS NULL) AS open FROM (
              SELECT run_id FROM responses WHERE slide_id = ?
              UNION ALL SELECT run_id FROM posts WHERE slide_id = ?
              UNION ALL SELECT run_id FROM board_places WHERE slide_id = ?
              UNION ALL SELECT run_id FROM run_notes WHERE slide_id = ?
            ) AS t JOIN runs r ON r.id = t.run_id WHERE r.rehearsal = 0`,
          [id, id, id, id],
        );
        const n = Number(results?.n ?? 0);
        if (n > 0) return reply.code(409).send({ error: 'Die Folie hat Ergebnisse', results: n, live: !!Number(results?.open) });
      }
      // Vor dem Löschen und vor dem Aufräumen der Bilder: Die Version hält sie fest
      if (opts.version === '1') versionId = await snapshotVersion(db, slide.presentation_id, 'delete', touchOf(request));
    }
    await transaction(db, async (conn) => {
      // Beginnt hier ein Abschnitt, übernimmt ihn die nächste Folie
      await keepSections(conn, slide.presentation_id, [id]);
      await exec(conn, 'DELETE FROM slides WHERE id = ?', [id]);
    });
    await touch(request, slide.presentation_id, { structure: true, versions: versionId !== null });
    cleanupLater(request, slide.presentation_id);
    return { ok: true, versionId };
  });

  app.post('/api/slides/:id/duplicate', ownSlide, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const slide = await one<
      ScheduleRow & { presentation_id: number; type: SlideType; config: string; notes: string | null; skipped: number }
    >(db, `SELECT presentation_id, type, config, notes, skipped, ${SCHEDULE_COLUMNS} FROM slides WHERE id = ?`, [id]);
    if (!slide) return reply.code(404).send({ error: 'Folie nicht gefunden' });
    const newId = await transaction(db, async (conn) => {
      const ids = (
        await query<{ id: number }>(conn, 'SELECT id FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE', [
          slide.presentation_id,
        ])
      ).map((s) => s.id);
      await ensureRoom(conn, slide.presentation_id, 1, contentBytes(slide.config, slide.notes));
      // Kopie einer ausgeblendeten Folie bleibt ausgeblendet (keinen Abschnittstitel, s. CLAUDE.md)
      const result = await insertSlide(
        conn,
        slide.presentation_id,
        0,
        slide.type,
        json(slide.config),
        slide.notes,
        scheduleFromRow(slide),
        null,
        slide.skipped === 1,
      );
      ids.splice(ids.indexOf(id) + 1, 0, result.insertId);
      await renumber(conn, ids);
      return result.insertId;
    });
    await touch(request, slide.presentation_id, { structure: true });
    return { id: newId };
  });

  /** Mehrfachauswahl im Editor: IDs der Folien (Reihenfolge egal, doppelte zählen einmal) */
  const slideIds = z.object({ ids: z.array(z.number().int()).min(1).max(300) });
  const changedList = (reply: import('fastify').FastifyReply) =>
    reply.code(409).send({ error: 'Die Folienliste hat sich gerade geändert' });

  /**
   * Mehrere Folien auf einmal löschen (Editor: Löschen mit „Rückgängig“): eine
   * Ergebnisprüfung, eine Version, eine Transaktion. Folien mit Ergebnissen echter
   * Durchführungen nur mit `dropResults` (sonst 409 mit Anzahl). Nicht (mehr)
   * vorhandene IDs zählen nicht. Bilder und Dateien räumt `cleanupLater` nach der
   * Antwort auf – die Version hält sie für „Rückgängig“ ohnehin fest.
   */
  app.post('/api/presentations/:id/slides/delete', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = slideIds.extend({ dropResults: z.boolean().optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Keine Folien ausgewählt' });
    const ids = (
      await query<{ id: number }>(db, 'SELECT id FROM slides WHERE presentation_id = ? AND id IN (?)', [id, [...new Set(body.data.ids)]])
    ).map((r) => r.id);
    if (ids.length === 0) return { ok: true, versionId: null, ids: [] };
    if (!body.data.dropResults) {
      const results = await one<{ n: number; open: number | null }>(
        db,
        `SELECT COUNT(*) AS n, MAX(r.ended_at IS NULL) AS open FROM (
            SELECT run_id FROM responses WHERE slide_id IN (?)
            UNION ALL SELECT run_id FROM posts WHERE slide_id IN (?)
            UNION ALL SELECT run_id FROM board_places WHERE slide_id IN (?)
            UNION ALL SELECT run_id FROM run_notes WHERE slide_id IN (?)
          ) AS t JOIN runs r ON r.id = t.run_id WHERE r.rehearsal = 0`,
        [ids, ids, ids, ids],
      );
      const n = Number(results?.n ?? 0);
      if (n > 0) return reply.code(409).send({ error: 'Die Folien haben Ergebnisse', results: n, live: !!Number(results?.open) });
    }
    // Vor dem Löschen: Aus der Version stellt „Rückgängig“ die Folien samt Bildern und Dateien wieder her
    const versionId = await snapshotVersion(db, id, 'delete', touchOf(request));
    await transaction(db, async (conn) => {
      await keepSections(conn, id, ids);
      await exec(conn, 'DELETE FROM slides WHERE presentation_id = ? AND id IN (?)', [id, ids]);
    });
    await touch(request, id, { structure: true, versions: versionId !== null });
    cleanupLater(request, id);
    return { ok: true, versionId, ids };
  });

  /**
   * Mehrere Folien duplizieren: Die Kopien folgen in ihrer Reihenfolge als Block
   * hinter der letzten ausgewählten Folie (ohne Abschnittstitel – sie gehören zum
   * Abschnitt, in dem sie landen).
   */
  app.post('/api/presentations/:id/slides/duplicate', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = slideIds.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Keine Folien ausgewählt' });
    const wanted = new Set(body.data.ids);
    const created = await transaction(db, async (conn) => {
      const rows = await query<ScheduleRow & { id: number; type: SlideType; config: string; notes: string | null; skipped: number }>(
        conn,
        `SELECT id, type, config, notes, skipped, ${SCHEDULE_COLUMNS} FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE`,
        [id],
      );
      const chosen = rows.filter((r) => wanted.has(r.id));
      if (chosen.length !== wanted.size) return null;
      await ensureRoom(
        conn,
        id,
        chosen.length,
        chosen.reduce((sum, s) => sum + contentBytes(s.config, s.notes), 0),
      );
      const order = rows.map((r) => r.id);
      let at = order.indexOf(chosen.at(-1)!.id) + 1;
      const newIds: number[] = [];
      for (const s of chosen) {
        const result = await insertSlide(conn, id, 0, s.type, json(s.config), s.notes, scheduleFromRow(s), null, s.skipped === 1);
        order.splice(at++, 0, result.insertId);
        newIds.push(result.insertId);
      }
      await renumber(conn, order);
      return newIds;
    });
    if (!created) return changedList(reply);
    await touch(request, id, { structure: true });
    return { ids: created };
  });

  /**
   * Einfügen aus der Zwischenablage des Editors (⌘/Strg+C, ⌘/Strg+V), auch aus einer
   * anderen Präsentation: Der Client nennt nur Quelle und Folien-IDs, die Folien liest
   * der Server selbst (Bildkennungen sind Zugriffsrechte, nie vom Client). Quelle
   * braucht das Recht „duplizieren“ (Nur-Ansehen darf nicht kopieren), sonst 404.
   * Aus einer anderen Präsentation bekommen Bilder und Dateien eigene Kennungen.
   * Mit Notizen, Ablaufplan und Ausblenden, ohne Abschnittstitel, Verknüpfung, Ergebnisse.
   */
  app.post('/api/presentations/:id/slides/paste', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = slideIds.extend({ from: z.number().int(), afterId: z.number().int().nullable().default(null) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Keine Folien in der Zwischenablage' });
    const { from, afterId } = body.data;
    const foreign = from !== id;
    if (foreign && !(await hasAccess(db, 'presentation', from, accountOf(request).id, 'duplicate'))) {
      return reply.code(404).send({ error: 'Die kopierten Folien gibt es nicht mehr' });
    }
    const wanted = [...new Set(body.data.ids)];
    const rows = await query<ScheduleRow & { id: number; type: SlideType; config: string; notes: string | null; skipped: number }>(
      db,
      `SELECT id, type, config, notes, skipped, ${SCHEDULE_COLUMNS} FROM slides WHERE presentation_id = ? AND id IN (?) ORDER BY position, id`,
      [from, wanted],
    );
    if (rows.length !== wanted.length) return reply.code(404).send({ error: 'Die kopierten Folien gibt es nicht mehr' });
    const chosen = rows.map((r) => ({ ...r, config: json<Record<string, unknown>>(r.config) }));
    const fileIds = foreign ? chosen.flatMap((s) => (hasDownloads(s) ? downloadFileIds(s.config) : [])) : [];
    if (fileIds.length > 0) {
      const sizes = await one<{ copied: number | null; used: number | null }>(
        db,
        `SELECT (SELECT SUM(size) FROM files WHERE presentation_id = ? AND public_id IN (?)) AS copied,
                (SELECT SUM(size) FROM files WHERE presentation_id = ?) AS used`,
        [from, [...new Set(fileIds)], id],
      );
      if (Number(sizes?.copied ?? 0) + Number(sizes?.used ?? 0) > MAX_PRESENTATION_FILE_BYTES) {
        return reply.code(413).send({ error: 'Mit den Dateien dieser Folien wären es zu viele Dateien für diese Präsentation.' });
      }
    }
    const created = await transaction(db, async (conn) => {
      const order = (
        await query<{ id: number }>(conn, 'SELECT id FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE', [id])
      ).map((s) => s.id);
      // Vor dem Kopieren der Bilder und Dateien
      await ensureRoom(
        conn,
        id,
        chosen.length,
        chosen.reduce((sum, s) => sum + contentBytes(s.config, s.notes), 0),
      );
      const assetMap = foreign
        ? await copyAssets(
            conn,
            from,
            id,
            chosen.flatMap((s) => (s.type === 'image' ? imageAssetIds(s.config) : [])),
          )
        : null;
      const fileMap = foreign ? await copyFiles(conn, from, id, fileIds) : null;
      let at = afterId === null ? order.length : order.indexOf(afterId) + 1 || order.length;
      const newIds: number[] = [];
      for (const s of chosen) {
        let config = s.config;
        if (assetMap && s.type === 'image') {
          // Ein fremdes Bild darf nie in der Zielpräsentation landen – fehlt die Kopie, bricht alles ab
          if (typeof s.config.asset !== 'string' || !assetMap.has(s.config.asset)) throw new PasteError();
          config = withAssetIds(s.config, (a) => assetMap.get(a));
        } else if (fileMap && hasDownloads(s)) config = withFileIds(s.config, (f) => fileMap.get(f));
        const result = await insertSlide(conn, id, 0, s.type, config, s.notes, scheduleFromRow(s), null, s.skipped === 1);
        order.splice(at++, 0, result.insertId);
        newIds.push(result.insertId);
      }
      await renumber(conn, order);
      return newIds;
    }).catch((err: unknown) => {
      if (err instanceof PasteError) return null;
      throw err;
    });
    if (!created) return reply.code(409).send({ error: 'Ein Folienbild ließ sich nicht kopieren' });
    await touch(request, id, { structure: true });
    return { ids: created };
  });

  /**
   * Importierte Folien (PDF-Seiten als zuvor hochgeladene Bilder) als Folgen von
   * Bild-Folien einfügen – hinter `afterId` oder am Ende.
   */
  // Eigenes Limit: 100+ Folien mit Sprechernotizen sprengen die üblichen 64 KB.
  app.post('/api/presentations/:id/slides/import', { ...editBeforeBody(), bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z
      .object({
        afterId: z.number().int().nullable().default(null),
        items: z
          .array(
            z.object({
              asset: z.string(),
              width: z.number().int(),
              height: z.number().int(),
              title: z.string().max(200).default(''),
              notes: notesInput.default(''),
              builds: buildsConfig.optional(),
              // In der Quelle ausgeblendet (PPTX `show="0"`) – bleibt ausgeblendet
              skipped: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(300),
      })
      .parse(request.body);
    const assets = new Set(
      (await query<{ public_id: string }>(db, 'SELECT public_id FROM assets WHERE presentation_id = ?', [id])).map((r) => r.public_id),
    );
    if (body.items.some((it) => !assets.has(it.asset) || (it.builds?.startImage && !assets.has(it.builds.startImage)))) {
      return reply.code(400).send({ error: 'Unbekanntes Folienbild' });
    }
    // Vorher eine Version, damit sich ein Import zurücknehmen lässt
    await snapshotVersion(db, id, 'import', touchOf(request));

    const created = await transaction(db, async (conn) => {
      const ids = (
        await query<{ id: number }>(conn, 'SELECT id FROM slides WHERE presentation_id = ? ORDER BY position, id FOR UPDATE', [id])
      ).map((s) => s.id);
      await ensureRoom(
        conn,
        id,
        body.items.length,
        body.items.reduce(
          (sum, it) => sum + contentBytes({ asset: it.asset, width: it.width, height: it.height, title: it.title, builds: it.builds }, it.notes),
          0,
        ),
      );
      let at = body.afterId === null ? ids.length : ids.indexOf(body.afterId) + 1 || ids.length;
      const newIds: number[] = [];
      for (const it of body.items) {
        const result = await insertSlide(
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
        ids.splice(at++, 0, result.insertId);
        newIds.push(result.insertId);
      }
      await renumber(conn, ids);
      return newIds;
    });
    await touch(request, id, { structure: true });
    return { ids: created };
  });

  /**
   * „Folienbilder aktualisieren“: neue Bilder (aus einem erneuten PDF-Export) für
   * bestehende Bildfolien – an Ort und Stelle. Folien-IDs, Reihenfolge, Animationen,
   * Notizen und alle Ergebnisse bleiben; nur Bild, Maße und Titel wechseln.
   * Die alten Bilder räumt `deleteOrphanAssets` später ab.
   */
  app.post('/api/presentations/:id/slides/replace-images', { ...editBeforeBody(), bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z
      .object({
        items: z
          .array(
            z.object({
              slideId: z.number().int(),
              asset: z.string(),
              width: z.number().int().min(1).max(10000),
              height: z.number().int().min(1).max(10000),
              title: z.string().max(200).optional(),
              /** Mit PowerPoint neu eingelesene Animationen; `null` entfernt sie, ohne Angabe bleiben die alten */
              builds: buildsConfig.nullable().optional(),
            }),
          )
          .min(1)
          .max(300),
      })
      .parse(request.body);
    const assets = new Set(
      (await query<{ public_id: string }>(db, 'SELECT public_id FROM assets WHERE presentation_id = ?', [id])).map((r) => r.public_id),
    );
    if (body.items.some((it) => !assets.has(it.asset) || (it.builds?.startImage && !assets.has(it.builds.startImage)))) {
      return reply.code(400).send({ error: 'Unbekanntes Folienbild' });
    }
    await snapshotVersion(db, id, 'images', touchOf(request));
    const result = await transaction(db, async (conn) => {
      const slides = new Map(
        (
          await query<{ id: number; config: string }>(
            conn,
            "SELECT id, config FROM slides WHERE presentation_id = ? AND type = 'image' FOR UPDATE",
            [id],
          )
        ).map((s) => [s.id, json<Record<string, unknown>>(s.config)]),
      );
      if (body.items.some((it) => !slides.has(it.slideId))) return null;
      for (const it of body.items) {
        const current = slides.get(it.slideId)!;
        const oldBuilds = (current as { builds?: BuildsConfig }).builds;
        const config = parseConfig('image', {
          ...current,
          asset: it.asset,
          width: it.width,
          height: it.height,
          title: it.title?.trim() ? it.title.trim().slice(0, 200) : current.title,
          // PowerPoint ohne Animation auf dieser Folie: eigene (`origin: 'manual'`) bleiben, neu zu messen
          builds:
            it.builds === undefined ? current.builds : (it.builds ?? (oldBuilds?.origin === 'manual' ? onNewImage(oldBuilds) : undefined)),
        });
        await exec(conn, 'UPDATE slides SET config = ?, source_hash = NULL, rev = rev + 1 WHERE id = ?', [
          JSON.stringify(config),
          it.slideId,
        ]);
      }
      return body.items.length;
    });
    if (result === null) return reply.code(400).send({ error: 'Unbekannte Bildfolie' });
    await touch(request, id, { slides: body.items.map((it) => it.slideId) });
    return { updated: result };
  });

  app.put('/api/presentations/:id/order', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    // `sections`: Abschnittstitel, die sich mit dem Verschieben ändern (gemeinsam, damit nichts halb gilt)
    const body = z.object({ ids: z.array(z.number().int()), sections: sectionChanges.default([]) }).parse(request.body);
    const existing = (await query<{ id: number }>(db, 'SELECT id FROM slides WHERE presentation_id = ?', [id])).map((s) => s.id);
    if (
      existing.length !== body.ids.length ||
      !body.ids.every((sid) => existing.includes(sid)) ||
      !body.sections.every((c) => existing.includes(c.id))
    ) {
      // Meist hat jemand anderes gerade Folien hinzugefügt oder gelöscht – der Editor lädt neu und versucht es erneut
      return reply.code(409).send({ error: 'Die Folienliste hat sich gerade geändert' });
    }
    await transaction(db, async (conn) => {
      await renumber(conn, body.ids);
      await applySections(conn, id, body.sections);
    });
    await touch(request, id, { structure: true });
    return { ok: true };
  });
}
