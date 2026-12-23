import { randomBytes } from 'node:crypto';
import { can } from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SHARE_ROLES } from './access.ts';
import { BRAND_COLUMNS, brandView, type BrandRow } from './brands.ts';
import { requireHost } from './auth.ts';
import { exec, one, query, transaction, type Db } from './db.ts';
import { sendSharedFile, sharedProtocol } from './protocol.ts';

/**
 * Sammel-Link fürs Fotoprotokoll (`/p/:token`, Tabellen `protocol_collections` und
 * `protocol_collection_runs`, Migration `029`): ein Link für mehrere beendete Durchführungen,
 * auch aus verschiedenen Präsentationen. Die Startseite listet sie (Präsentation, Datum,
 * Teilnehmende), jedes Protokoll liegt unter `/p/:token/:n`. Nach außen gehen nur die Nummern
 * (`position`: bleibt beim Ändern des Links stabil, eine entfernte wird nie neu vergeben), nie interne Kennungen.
 *
 * Bei jedem Abruf neu geprüft: Link nicht abgelaufen, Durchführung beendet und kein Probelauf,
 * Präsentation nicht im Papierkorb und das Konto des Links darf sie noch durchführen (Rolle
 * entzogen → fällt heraus). Namen, Folien und Dateien gelten für alle Protokolle des Links
 * gemeinsam – unabhängig vom Einzel-Link einer Durchführung.
 */

/** Höchstens so viele Durchführungen je Sammel-Link */
export const MAX_COLLECTION_RUNS = 100;
/** Höchstens so viele Sammel-Links je Konto */
export const MAX_COLLECTIONS = 200;

/** Freigabe-Rollen, die Durchführungen sehen dürfen (Recht `host`) */
const HOST_ROLES = SHARE_ROLES.filter((r) => can(r, 'host'));
const HOST_ROLE_LIST = HOST_ROLES.map(() => '?').join(', ');

const input = z.object({
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(200),
  runIds: z.array(z.number().int().positive()).min(1, 'Bitte mindestens eine Durchführung auswählen').max(MAX_COLLECTION_RUNS),
  names: z.boolean().default(true),
  slides: z.boolean().default(false),
  files: z.boolean().default(false),
  /** Ablauf (ISO), `null` = nie */
  expiresAt: z.string().datetime({ offset: true }).nullable().default(null),
});

interface CollectionRow {
  id: number;
  user_id: number;
  token: string;
  title: string;
  names: number;
  slides: number;
  files: number;
  expires_at: Date | null;
}

interface SharedRunRow extends BrandRow {
  position: number;
  id: number;
  presentation_id: number;
  state: string;
  title: string;
  started_at: Date;
  ended_at: Date;
  participants: number;
}

/** Gültiger Sammel-Link zum Token (nicht abgelaufen) */
export function sharedCollection(db: Db, token: string) {
  return one<CollectionRow>(
    db,
    `SELECT id, user_id, token, title, names, slides, files, expires_at FROM protocol_collections
      WHERE token = ? AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP(3))`,
    [token],
  );
}

/** Durchführungen eines Sammel-Links, die gerade gezeigt werden dürfen (neueste zuerst) */
function collectionRuns(db: Db, collection: Pick<CollectionRow, 'id' | 'user_id'>, position?: number) {
  return query<SharedRunRow>(
    db,
    `SELECT cr.position, r.id, r.presentation_id, r.state, p.title, r.started_at, r.ended_at,
            (SELECT COUNT(*) FROM participants pa WHERE pa.run_id = r.id) AS participants, ${BRAND_COLUMNS}
       FROM protocol_collection_runs cr
       JOIN runs r ON r.id = cr.run_id
       JOIN presentations p ON p.id = r.presentation_id
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN presentation_shares sh ON sh.presentation_id = p.id AND sh.user_id = ?
      WHERE cr.collection_id = ? ${position === undefined ? '' : 'AND cr.position = ?'}
        AND r.ended_at IS NOT NULL AND r.rehearsal = 0 AND p.deleted_at IS NULL
        AND (p.user_id = ? OR sh.role IN (${HOST_ROLE_LIST}))
      ORDER BY r.started_at DESC, cr.position`,
    [collection.user_id, collection.id, ...(position === undefined ? [] : [position]), collection.user_id, ...HOST_ROLES],
  );
}

/** Übersicht des Sammel-Links für die Startseite – nur Nummer, Titel, Zeitraum, Teilnehmende */
export async function collectionOverview(db: Db, token: string) {
  const collection = await sharedCollection(db, token);
  if (!collection) return null;
  const runs = await collectionRuns(db, collection);
  // Branding der Startseite: nur wenn alle Durchführungen dasselbe tragen (sonst neutral) –
  // jedes Protokoll zeigt ohnehin sein eigenes
  const brandIds = new Set(runs.map((r) => r.brand_id ?? null));
  const brand = runs.length > 0 && brandIds.size === 1 && runs[0]!.brand_id ? brandView(runs[0]!) : null;
  return {
    kind: 'collection' as const,
    title: collection.title,
    brand,
    runs: runs.map((r) => ({
      n: Number(r.position),
      title: r.title,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      participants: Number(r.participants),
    })),
  };
}

/** Durchführung Nummer `n` eines gültigen Sammel-Links samt Optionen */
async function collectionRun(db: Db, token: string, n: number) {
  const collection = await sharedCollection(db, token);
  if (!collection) return null;
  const [run] = await collectionRuns(db, collection, n);
  return run ? { collection, run } : null;
}

/**
 * Prüft die gewählten Durchführungen: vorhanden, beendet, kein Probelauf, Präsentation nicht im
 * Papierkorb, und das Konto darf sie durchführen. Liefert die Kennungen ohne Doppelte oder einen Fehler.
 */
async function checkRuns(db: Db, userId: number, runIds: number[]): Promise<{ ids: number[] } | { error: string; status: number }> {
  const ids = [...new Set(runIds)];
  const rows = await query<{ id: number }>(
    db,
    `SELECT r.id FROM runs r
       JOIN presentations p ON p.id = r.presentation_id
       LEFT JOIN presentation_shares sh ON sh.presentation_id = p.id AND sh.user_id = ?
      WHERE r.id IN (${ids.map(() => '?').join(', ')})
        AND r.ended_at IS NOT NULL AND r.rehearsal = 0 AND p.deleted_at IS NULL
        AND (p.user_id = ? OR sh.role IN (${HOST_ROLE_LIST}))`,
    [userId, ...ids, userId, ...HOST_ROLES],
  );
  if (rows.length !== ids.length) {
    return { error: 'Eine der Durchführungen gibt es nicht (mehr), sie läuft noch oder du darfst sie nicht teilen', status: 400 };
  }
  return { ids };
}

function expiryOf(expiresAt: string | null): Date | null | { error: string } {
  if (expiresAt === null) return null;
  const date = new Date(expiresAt);
  return date.getTime() <= Date.now() ? { error: 'Das Ablaufdatum liegt in der Vergangenheit' } : date;
}

function collectionState(row: CollectionRow, runIds: number[]) {
  return {
    id: row.id,
    title: row.title,
    url: `/p/${row.token}`,
    names: !!row.names,
    slides: !!row.slides,
    files: !!row.files,
    expiresAt: row.expires_at,
    runIds,
  };
}

export function protocolCollectionRoutes(app: FastifyInstance, db: Db) {
  const host = { preHandler: requireHost(db) };

  /** Beendete echte Durchführungen aller Präsentationen, die das Konto durchführen darf – zur Auswahl */
  app.get('/api/protocol-runs', host, async (request) => {
    const userId = request.account!.id;
    const rows = await query<{
      id: number;
      presentation_id: number;
      title: string;
      started_at: Date;
      ended_at: Date;
      participants: number;
    }>(
      db,
      `SELECT r.id, r.presentation_id, p.title, r.started_at, r.ended_at,
              (SELECT COUNT(*) FROM participants pa WHERE pa.run_id = r.id) AS participants
         FROM runs r
         JOIN presentations p ON p.id = r.presentation_id
         LEFT JOIN presentation_shares sh ON sh.presentation_id = p.id AND sh.user_id = ?
        WHERE r.ended_at IS NOT NULL AND r.rehearsal = 0 AND p.deleted_at IS NULL
          AND (p.user_id = ? OR sh.role IN (${HOST_ROLE_LIST}))
        ORDER BY r.started_at DESC
        LIMIT 2000`,
      [userId, userId, ...HOST_ROLES],
    );
    return rows.map((r) => ({
      id: r.id,
      presentationId: r.presentation_id,
      title: r.title,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      participants: Number(r.participants),
    }));
  });

  /** Eigene Sammel-Links (auch abgelaufene – die lassen sich mit neuem Datum wieder öffnen) */
  app.get('/api/protocol-collections', host, async (request) => {
    const userId = request.account!.id;
    const rows = await query<CollectionRow>(
      db,
      'SELECT id, user_id, token, title, names, slides, files, expires_at FROM protocol_collections WHERE user_id = ? ORDER BY created_at DESC',
      [userId],
    );
    const runs = rows.length
      ? await query<{ collection_id: number; run_id: number }>(
          db,
          `SELECT collection_id, run_id FROM protocol_collection_runs
            WHERE collection_id IN (${rows.map(() => '?').join(', ')}) ORDER BY position`,
          rows.map((r) => r.id),
        )
      : [];
    return rows.map((row) =>
      collectionState(
        row,
        runs.filter((r) => r.collection_id === row.id).map((r) => r.run_id),
      ),
    );
  });

  app.post('/api/protocol-collections', host, async (request, reply) => {
    const userId = request.account!.id;
    const parsed = input.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Ungültige Eingabe' });
    const body = parsed.data;
    const expires = expiryOf(body.expiresAt);
    if (expires && 'error' in expires) return reply.code(400).send({ error: expires.error });
    const checked = await checkRuns(db, userId, body.runIds);
    if ('error' in checked) return reply.code(checked.status).send({ error: checked.error });
    const token = randomBytes(24).toString('base64url');
    const created = await transaction(db, async (conn) => {
      // Zählen unter Sperre der Konto-Zeile – zwei gleichzeitige Anfragen überschreiten die Grenze nicht
      await one(conn, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
      const count = await one<{ n: number }>(conn, 'SELECT COUNT(*) AS n FROM protocol_collections WHERE user_id = ?', [userId]);
      if (Number(count?.n ?? 0) >= MAX_COLLECTIONS) return null;
      const result = await exec(
        conn,
        'INSERT INTO protocol_collections (user_id, token, title, names, slides, files, expires_at, last_position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, token, body.title, body.names ? 1 : 0, body.slides ? 1 : 0, body.files ? 1 : 0, expires, checked.ids.length],
      );
      const id = Number(result.insertId);
      await exec(
        conn,
        `INSERT INTO protocol_collection_runs (collection_id, run_id, position) VALUES ${checked.ids.map(() => '(?, ?, ?)').join(', ')}`,
        checked.ids.flatMap((runId, i) => [id, runId, i + 1]),
      );
      return id;
    });
    if (created === null) return reply.code(409).send({ error: `Höchstens ${MAX_COLLECTIONS} Sammel-Links je Konto` });
    const row = await one<CollectionRow>(
      db,
      'SELECT id, user_id, token, title, names, slides, files, expires_at FROM protocol_collections WHERE id = ?',
      [created],
    );
    return collectionState(row!, checked.ids);
  });

  /**
   * Sammel-Link ändern (Titel, Durchführungen, Optionen, Ablauf). Der Link bleibt gleich; bleibende
   * Durchführungen behalten ihre Nummer, neue bekommen die nächsten – geteilte Unterseiten bleiben gültig.
   */
  app.put('/api/protocol-collections/:id', host, async (request, reply) => {
    const userId = request.account!.id;
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const parsed = input.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Ungültige Eingabe' });
    const body = parsed.data;
    const expires = expiryOf(body.expiresAt);
    if (expires && 'error' in expires) return reply.code(400).send({ error: expires.error });
    const checked = await checkRuns(db, userId, body.runIds);
    if ('error' in checked) return reply.code(checked.status).send({ error: checked.error });
    const ok = await transaction(db, async (conn) => {
      const row = await one<{ id: number; last_position: number }>(
        conn,
        'SELECT id, last_position FROM protocol_collections WHERE id = ? AND user_id = ? FOR UPDATE',
        [id, userId],
      );
      if (!row) return false;
      await exec(conn, 'UPDATE protocol_collections SET title = ?, names = ?, slides = ?, files = ?, expires_at = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [
        body.title,
        body.names ? 1 : 0,
        body.slides ? 1 : 0,
        body.files ? 1 : 0,
        expires,
        id,
      ]);
      const existing = await query<{ run_id: number; position: number }>(
        conn,
        'SELECT run_id, position FROM protocol_collection_runs WHERE collection_id = ?',
        [id],
      );
      const keep = new Set(checked.ids);
      const gone = existing.filter((r) => !keep.has(r.run_id)).map((r) => r.run_id);
      if (gone.length) {
        await exec(conn, `DELETE FROM protocol_collection_runs WHERE collection_id = ? AND run_id IN (${gone.map(() => '?').join(', ')})`, [
          id,
          ...gone,
        ]);
      }
      const known = new Set(existing.map((r) => r.run_id));
      const added = checked.ids.filter((runId) => !known.has(runId));
      // Nie eine schon einmal vergebene Nummer – ein alter Link auf `/p/:token/:n` zeigte sonst eine andere Durchführung
      let next = Math.max(Number(row.last_position), ...existing.map((r) => Number(r.position)));
      if (added.length) {
        await exec(
          conn,
          `INSERT INTO protocol_collection_runs (collection_id, run_id, position) VALUES ${added.map(() => '(?, ?, ?)').join(', ')}`,
          added.flatMap((runId) => [id, runId, ++next]),
        );
        await exec(conn, 'UPDATE protocol_collections SET last_position = ? WHERE id = ?', [next, id]);
      }
      return true;
    });
    if (!ok) return reply.code(404).send({ error: 'Sammel-Link nicht gefunden' });
    const row = await one<CollectionRow>(
      db,
      'SELECT id, user_id, token, title, names, slides, files, expires_at FROM protocol_collections WHERE id = ?',
      [id],
    );
    return collectionState(row!, checked.ids);
  });

  /** Zurückziehen: Link und Unterseiten antworten danach mit 404 */
  app.delete('/api/protocol-collections/:id', host, async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const result = await exec(db, 'DELETE FROM protocol_collections WHERE id = ? AND user_id = ?', [id, request.account!.id]);
    if (result.affectedRows === 0) return reply.code(404).send({ error: 'Sammel-Link nicht gefunden' });
    return { ok: true };
  });

  /** Protokoll Nummer `n` eines Sammel-Links */
  app.get('/api/protocol/:token/runs/:n', async (request, reply) => {
    const parsed = z.object({ token: z.string().max(64), n: z.coerce.number().int().positive() }).safeParse(request.params);
    const found = parsed.success ? await collectionRun(db, parsed.data.token, parsed.data.n) : null;
    const data = found
      ? await sharedProtocol(db, found.run, {
          names: !!found.collection.names,
          slides: !!found.collection.slides,
          files: !!found.collection.files,
        })
      : null;
    if (!data) return reply.code(404).send({ error: 'Dieses Protokoll ist nicht (mehr) geteilt oder der Link ist abgelaufen' });
    reply.header('Cache-Control', 'no-store');
    return { ...data, collection: found!.collection.title };
  });

  /** Datei aus einem Protokoll des Sammel-Links – nur mit „Dateien einschließen“, solange der Link gilt */
  const sharedFile = async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = z
      .object({
        token: z.string().max(64),
        n: z.coerce.number().int().positive(),
        k: z.coerce.number().int().positive(),
        name: z.string().max(600).optional(),
      })
      .safeParse(request.params);
    if (!parsed.success) return reply.code(404).send({ error: 'Nicht gefunden' });
    const found = await collectionRun(db, parsed.data.token, parsed.data.n);
    if (!found?.collection.files) return reply.code(404).send({ error: 'Nicht gefunden' });
    return sendSharedFile(db, request, reply, found.run, parsed.data.k);
  };
  app.get('/api/protocol/:token/runs/:n/files/:k', sharedFile);
  app.get('/api/protocol/:token/runs/:n/files/:k/:name', sharedFile);
}
