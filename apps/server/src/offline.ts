import { buildSteps, type DisplayView, type OfflineDeck, type RunState, type Slide } from '@slides/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAccess } from './access.ts';
import { query, type Db } from './db.ts';
import { loadSnapshot, type Snapshot } from './snapshot.ts';
import { displayView } from './views.ts';

/**
 * Vorrat für den Offline-Modus: Das Steuerpult lädt ihn beim Öffnen und blättert damit weiter,
 * wenn das Netz ausfällt (shared `offline.ts`). Die Beamer-Ansichten baut hier derselbe Code
 * wie live – so gehen auch offline weder Quizlösungen noch Dateikennungen noch (bei „Anonym“)
 * Namen an den Beamer.
 */

/** Beamer-Ansicht je Folie, wie frisch betreten: ohne Antworten, Beiträge und Einblendungen */
export function offlineDisplays(snap: Snapshot): DisplayView[] {
  return snap.slides.map((slide, index) => {
    const state: RunState = {
      ...snap.run.state,
      slideId: slide.id,
      build: {},
      blank: null,
      pause: null,
      spotlight: null,
      leaderboard: false,
      resultsVisible: (slide.config as { startHidden?: unknown }).startHidden !== true,
      picker: snap.run.state.picker ? { ...snap.run.state.picker, shown: false } : null,
      turns: snap.run.state.turns ? { ...snap.run.state.turns, shown: false } : null,
    };
    return displayView(
      { ...snap, run: { ...snap.run, state }, current: slide, index, responses: [], posts: [], board: null, votes: new Map() },
      0,
    );
  });
}

/** Animationsschritte offline: das Quiz-Finale deckt nur der Server auf (verdeckte Namen verlassen ihn nie vorher) */
const offlineSteps = (slide: Slide) => (slide.type === 'podium' ? 0 : buildSteps(slide));

export function offlineRoutes(app: FastifyInstance, db: Db) {
  app.get('/api/runs/:id/offline', requireAccess(db, 'run', 'host'), async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
    const snap = await loadSnapshot(db, id);
    if (!snap || snap.run.ended) return reply.code(404).send({ error: 'Durchführung nicht gefunden' });
    const rows = await query<{ id: number; notes: string | null }>(db, 'SELECT id, notes FROM slides WHERE presentation_id = ?', [
      snap.run.presentationId,
    ]);
    const notes = new Map(rows.map((r) => [r.id, r.notes ?? '']));
    const displays = offlineDisplays(snap);
    return {
      slides: snap.slides.map((slide, i) => ({
        slide,
        notes: notes.get(slide.id) ?? '',
        steps: offlineSteps(slide),
        skipped: snap.skipped?.has(slide.id) ?? false,
        display: displays[i]!,
      })),
    } satisfies OfflineDeck;
  });
}
