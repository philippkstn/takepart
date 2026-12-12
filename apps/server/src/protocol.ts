import { randomBytes } from 'node:crypto';
import {
  anonymousTaskSummary,
  publicDownloadConfig,
  publicTasksConfig,
  type BoardSummary,
  type SlideConfigs,
  type SlideResults,
  type TaskSummary,
} from '@slides/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAccess } from './access.ts';
import { exec, one, type Db } from './db.ts';
import { protocolShareState, runResults } from './runs.ts';
import { remapBoardKey } from './transfer.ts';

/**
 * Geteiltes Fotoprotokoll (`/p/:token`). Anders als die Folien-Freigabe (`/h/:token`)
 * enthält es bewusst Kartentexte, Freitexte, Gruppen und – wenn nicht abgewählt –
 * Namen (Gruppeneinteilung, Autorinnen und Autoren bei Q&A). Nie enthalten:
 * interne IDs (werden fortlaufend neu nummeriert), Tokens, Codes, ausgeblendete
 * oder nicht freigegebene Beiträge, der Link selbst, Sprechernotizen. Folienbilder
 * (deren zufällige `public_id` die Zugriffskontrolle ist) nur, wenn beim Teilen
 * „Folien mitteilen“ gewählt wurde – sonst verlässt keine Bildkennung den Server.
 */

type RunResults = NonNullable<Awaited<ReturnType<typeof runResults>>>;
type ResultSlide = RunResults['slides'][number];
type IdMap = Map<number, number>;

function remapRecord<T>(record: Record<string, T>, map: (key: string) => string | null): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    const next = map(key);
    if (next !== null) out[next] = value;
  }
  return out;
}

/** Kartenwand ohne interne IDs: Karten und Gruppen bekommen laufende Nummern, Schlüssel werden umgeschrieben. */
function publicBoard(
  board: BoardSummary,
  results: SlideResults | null,
  names: boolean,
): { board: BoardSummary; results: SlideResults | null } {
  const cards = board.cards.filter((c) => c.status === 'visible');
  const posts: IdMap = new Map(cards.map((c, i) => [c.id, i + 1]));
  const groups: IdMap = new Map(board.view.groups.map((g, i) => [g.id, i + 1]));
  const key = (k: string) => remapBoardKey(k, posts, groups);
  const { view } = board;
  return {
    board: {
      view: {
        ...view,
        groups: view.groups.map((g) => ({ ...g, id: groups.get(g.id)! })),
        targets: view.targets.flatMap((k) => key(k) ?? []),
        places: remapRecord(view.places, key),
        rows: view.rows.flatMap((r) => {
          const k = key(r.key);
          return k ? [{ ...r, key: k }] : [];
        }),
        totals: remapRecord(view.totals, key),
        tagCounts: remapRecord(view.tagCounts, key),
        tied: view.tied.flatMap((k) => key(k) ?? []),
        chosen: remapRecord(view.chosen, key),
        rated: remapRecord(view.rated ?? {}, key),
        ratedFixed: remapRecord(view.ratedFixed ?? {}, key),
      },
      cards: cards.map((c) => ({
        ...c,
        id: posts.get(c.id)!,
        authorName: names ? c.authorName : null,
        group: c.group === null || c.group === undefined ? null : (groups.get(c.group) ?? null),
      })),
    },
    results:
      results?.type === 'board'
        ? {
            ...results,
            dots: remapRecord(results.dots, key),
            ratings: remapRecord(results.ratings, key),
            picks: remapRecord(results.picks, key),
          }
        : results,
  };
}

/**
 * Konfiguration einer Folie für den geteilten Link: Bildfolien ohne Animationen
 * und – ohne „Folien mitteilen“ – ohne Bildkennung, nur mit dem Titel.
 */
export function publicSlideConfig(slide: Pick<ResultSlide, 'type' | 'config'>, withSlides: boolean): ResultSlide['config'] {
  // Dateikennungen sind Zugriffsrechte – nie im geteilten Link
  if (slide.type === 'download') return publicDownloadConfig(slide.config as SlideConfigs['download']) as unknown as ResultSlide['config'];
  // Aufgaben-Folie: auch ohne Ziele (Schlüssel = Dateikennungen) und Treffpunkte (Links)
  if (slide.type === 'tasks')
    return publicTasksConfig(slide.config as SlideConfigs['tasks'], {
      groups: false,
      team: null,
      step: Number.POSITIVE_INFINITY,
    }) as unknown as ResultSlide['config'];
  if (slide.type !== 'image') return slide.config;
  const { asset, width, height, title } = slide.config as SlideConfigs['image'];
  return (withSlides ? { asset, width, height, title } : { title }) as ResultSlide['config'];
}

/**
 * Daten des Fotoprotokolls für den geteilten Link. `names = false` lässt Personennamen weg,
 * `withSlides = true` gibt die Folienbilder mit.
 */
export function publicProtocol(data: RunResults, names: boolean, withSlides = false) {
  const slides = data.slides.map((s: ResultSlide, i) => {
    const board = s.board ? publicBoard(s.board, s.results, names) : null;
    const posts = s.posts
      .filter((p) => p.status === 'visible' || p.status === 'answered')
      .map((p, j) => ({ ...p, id: j + 1, authorName: names ? p.authorName : null }));
    return {
      id: i + 1,
      type: s.type,
      typeLabel: s.typeLabel,
      headline: s.headline,
      config: publicSlideConfig(s, withSlides),
      note: s.note,
      results: board ? board.results : s.results,
      responses: s.responses,
      posts,
      sentence: s.sentence,
      board: board?.board ?? null,
      teams: s.teams
        ? s.teams.map((t) => (names ? { name: t.name, members: t.members } : { name: t.name, members: [], size: t.members.length }))
        : null,
      tasks: s.tasks ? publicTaskSummary(names ? s.tasks : anonymousTaskSummary(s.tasks)) : s.tasks,
    };
  });
  return {
    title: data.title,
    startedAt: data.startedAt,
    endedAt: data.endedAt,
    participants: data.participants,
    brand: data.brand,
    names,
    withSlides,
    slides,
  };
}

/** Geteilter Link: Treffpunkte mit Teams-/Zoom-Adresse sind Zugänge – nur Räume als Text bleiben */
function publicTaskSummary(summary: TaskSummary): TaskSummary {
  return {
    ...summary,
    groups: summary.groups?.map((g) => ({ ...g, place: g.place && /https?:\/\//i.test(g.place) ? null : g.place })) ?? null,
  };
}

export async function protocolData(db: Db, token: string) {
  // Abgelaufene Links verhalten sich wie zurückgezogene (404); der Token bleibt,
  // damit ein neues Ablaufdatum denselben Link wieder öffnet.
  const run = await one<{ id: number; protocol_names: number; protocol_slides: number }>(
    db,
    `SELECT id, protocol_names, protocol_slides FROM runs
      WHERE protocol_token = ? AND (protocol_expires IS NULL OR protocol_expires > UTC_TIMESTAMP(3))
        AND presentation_id IN (SELECT id FROM presentations WHERE deleted_at IS NULL)`,
    [token],
  );
  if (!run) return null;
  const data = await runResults(db, run.id);
  return data ? publicProtocol(data, !!run.protocol_names, !!run.protocol_slides) : null;
}

export function protocolRoutes(app: FastifyInstance, db: Db) {
  /**
   * Fotoprotokoll teilen (eigener, zufälliger Link) oder zurückziehen.
   * `expiresAt`: Ablaufzeitpunkt (ISO), `null` = läuft nie ab, weggelassen = unverändert.
   */
  app.post('/api/runs/:id/protocol-share', requireAccess(db, 'run', 'host'), async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
    const body = z
      .object({
        enabled: z.boolean(),
        names: z.boolean().default(true),
        slides: z.boolean().default(false),
        expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
      })
      .parse(request.body);
    const expires = body.expiresAt === undefined ? undefined : body.expiresAt === null ? null : new Date(body.expiresAt);
    if (body.enabled && expires && expires.getTime() <= Date.now()) {
      return reply.code(400).send({ error: 'Das Ablaufdatum liegt in der Vergangenheit' });
    }
    const result = body.enabled
      ? await exec(
          db,
          `UPDATE runs SET protocol_token = COALESCE(protocol_token, ?), protocol_names = ?, protocol_slides = ?${
            expires === undefined ? '' : ', protocol_expires = ?'
          } WHERE id = ?`,
          [randomBytes(24).toString('base64url'), body.names ? 1 : 0, body.slides ? 1 : 0, ...(expires === undefined ? [] : [expires]), id],
        )
      : await exec(
          db,
          'UPDATE runs SET protocol_token = NULL, protocol_names = 1, protocol_slides = 0, protocol_expires = NULL WHERE id = ?',
          [id],
        );
    if (result.affectedRows === 0) return reply.code(404).send({ error: 'Durchführung nicht gefunden' });
    const run = await one<{
      protocol_token: string | null;
      protocol_names: number;
      protocol_slides: number;
      protocol_expires: Date | null;
    }>(db, 'SELECT protocol_token, protocol_names, protocol_slides, protocol_expires FROM runs WHERE id = ?', [id]);
    return { protocol: run ? protocolShareState(run) : null };
  });

  app.get('/api/protocol/:token', async (request, reply) => {
    const { token } = z.object({ token: z.string().max(64) }).parse(request.params);
    const data = await protocolData(db, token);
    if (!data) return reply.code(404).send({ error: 'Dieses Protokoll ist nicht (mehr) geteilt oder der Link ist abgelaufen' });
    reply.header('Cache-Control', 'no-store');
    return data;
  });
}
