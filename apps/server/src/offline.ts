import {
  buildSteps,
  edgeSlide,
  initialRunState,
  parseRejoinHint,
  type BrandView,
  type DisplayView,
  type OfflineDeck,
  type OfflinePack,
  type RejoinHint,
  type RunState,
  type Slide,
  type SlideSchedule,
} from '@slides/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAccess } from './access.ts';
import { BRAND_COLUMNS, brandView, type BrandRow } from './brands.ts';
import { json, one, query, type Db } from './db.ts';
import { applyStartHidden } from './runs.ts';
import { loadSchedule } from './schedule.ts';
import { loadSections } from './sections.ts';
import { loadSkipped } from './skipped.ts';
import { loadSlides, loadSnapshot, type Snapshot } from './snapshot.ts';
import { displayView, hostView } from './views.ts';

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

function offlineDeck(snap: Snapshot, notes: ReadonlyMap<number, string>): OfflineDeck {
  const displays = offlineDisplays(snap);
  return {
    slides: snap.slides.map((slide, i) => ({
      slide,
      notes: notes.get(slide.id) ?? '',
      steps: offlineSteps(slide),
      skipped: snap.skipped?.has(slide.id) ?? false,
      display: displays[i]!,
    })),
  };
}

/** Momentaufnahme einer Präsentation, die gerade nicht läuft – wie frisch gestartet, ohne Personen und Code */
export function draftSnapshot(p: {
  presentationId: number;
  title: string;
  brand: BrandView | null;
  shareSlides: boolean;
  rejoinHint: RejoinHint;
  anonymous: boolean;
  targetMinutes: number | null;
  slides: Slide[];
  schedule: Map<number, SlideSchedule>;
  sections: Map<number, string>;
  skipped: Set<number>;
  now: number;
}): Snapshot {
  const { slides, schedule, sections, skipped, now, ...settings } = p;
  const first = edgeSlide(
    slides.map((s) => s.id),
    'first',
    skipped,
  );
  const state = initialRunState(first);
  applyStartHidden(state, slides, null);
  const index = slides.findIndex((s) => s.id === first);
  return {
    run: {
      ...settings,
      id: 0,
      code: null,
      displayToken: '',
      ended: false,
      state,
      startedAt: now,
      handoutToken: null,
      rehearsal: false,
      fakeParticipants: 0,
    },
    slides,
    notes: '',
    schedule,
    sections,
    skipped,
    current: slides[index] ?? null,
    index,
    responses: [],
    posts: [],
    board: null,
    parking: [],
    recall: null,
    votes: new Map(),
    names: new Map(),
    fakeIds: new Set(),
    downloadRows: [],
    participantTotal: 0,
    teamTags: new Map(),
    leaderboard: [],
    counts: new Map(),
    now,
  };
}

export function offlinePack(snap: Snapshot, notes: ReadonlyMap<number, string>, updatedAt: string): OfflinePack {
  const view = hostView({ ...snap, notes: notes.get(snap.current?.id ?? -1) ?? '' }, 0);
  return { presentationId: snap.run.presentationId, title: snap.run.title, updatedAt, view, deck: offlineDeck(snap, notes) };
}

async function loadNotes(db: Db, presentationId: number): Promise<Map<number, string>> {
  const rows = await query<{ id: number; notes: string | null }>(db, 'SELECT id, notes FROM slides WHERE presentation_id = ?', [
    presentationId,
  ]);
  return new Map(rows.map((r) => [r.id, r.notes ?? '']));
}

export function offlineRoutes(app: FastifyInstance, db: Db) {
  const idParam = z.object({ id: z.coerce.number().int() });

  /** Vorrat einer laufenden Durchführung (Netzausfall mitten im Vortrag) */
  app.get('/api/runs/:id/offline', requireAccess(db, 'run', 'host'), async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const snap = await loadSnapshot(db, id);
    if (!snap || snap.run.ended) return reply.code(404).send({ error: 'Durchführung nicht gefunden' });
    return offlineDeck(snap, await loadNotes(db, snap.run.presentationId));
  });

  /** Vorrat einer Präsentation (ohne Netz öffnen und starten) – keine Daten aus Durchführungen */
  app.get('/api/presentations/:id/offline', requireAccess(db, 'presentation', 'host'), async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const pres = await one<
      BrandRow & {
        title: string;
        updated_at: Date;
        share_slides: number;
        rejoin_hint: string | null;
        anonymous: number;
        target_minutes: number | null;
      }
    >(
      db,
      `SELECT p.title, p.updated_at, p.share_slides, p.rejoin_hint, p.anonymous, p.target_minutes, ${BRAND_COLUMNS}
         FROM presentations p LEFT JOIN brands b ON b.id = p.brand_id WHERE p.id = ?`,
      [id],
    );
    if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });
    const snap = draftSnapshot({
      presentationId: id,
      title: pres.title,
      brand: brandView(pres),
      shareSlides: !!pres.share_slides,
      rejoinHint: parseRejoinHint(pres.rejoin_hint ? json(pres.rejoin_hint) : null),
      anonymous: !!pres.anonymous,
      targetMinutes: pres.target_minutes,
      slides: await loadSlides(db, id),
      schedule: await loadSchedule(db, id),
      sections: await loadSections(db, id),
      skipped: await loadSkipped(db, id),
      now: Date.now(),
    });
    return offlinePack(snap, await loadNotes(db, id), pres.updated_at.toISOString());
  });
}
