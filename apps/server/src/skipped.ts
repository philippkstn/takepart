import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { accessOf, requireAccess } from './access.ts';
import { exec, query, type Conn, type Db } from './db.ts';
import { touchOf, touchPresentation, type EditHub } from './editing.ts';
import type { LiveHub } from './live.ts';

/**
 * Ausgeblendete Folien (Spalte `slides.skipped`, wie „Folie ausblenden“ in PowerPoint und
 * Google Slides): Beim Blättern in einer Durchführung übersprungen, in Freigabe und Fotoprotokoll
 * nur mit Ergebnissen. Gehört nicht zum `Slide`-Typ – Editor und Steuerpult bekommen die IDs
 * getrennt. Bei verknüpften Folien setzt der nächste Abgleich den Stand der Quelle.
 */

/** IDs der ausgeblendeten Folien einer Präsentation */
export async function loadSkipped(db: Conn, presentationId: number): Promise<Set<number>> {
  const rows = await query<{ id: number }>(db, 'SELECT id FROM slides WHERE presentation_id = ? AND skipped = 1', [presentationId]);
  return new Set(rows.map((r) => r.id));
}

export function skippedRoutes(app: FastifyInstance, db: Db, live: LiveHub, edits: EditHub) {
  /** Folien aus- oder einblenden (eine oder mehrere, z. B. aus der Mehrfachauswahl) */
  app.put('/api/presentations/:id/skipped', requireAccess(db, 'presentation', 'edit'), async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
    const body = z.object({ ids: z.array(z.number().int()).min(1).max(1000), skipped: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Ungültige Angaben' });
    const value = body.data.skipped ? 1 : 0;
    const placeholders = body.data.ids.map(() => '?').join(', ');
    const result = await exec(
      db,
      `UPDATE slides SET skipped = ?, rev = rev + 1 WHERE presentation_id = ? AND skipped <> ? AND id IN (${placeholders})`,
      [value, id, value, ...body.data.ids],
    );
    if (result.affectedRows > 0) {
      await touchPresentation(db, live, edits, accessOf(request).presentationId, touchOf(request), { structure: true });
    }
    return { changed: result.affectedRows };
  });
}
