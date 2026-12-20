import { hasDownloads, LOGO_MAX_BYTES, parseRejoinHint, rejoinHintSchema } from '@slides/shared';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGzip, gunzip as gunzipCb } from 'node:zlib';
import {
  cleanTextRuns,
  isResponseType,
  liveTurns,
  MAX_SLIDES_PER_PRESENTATION,
  parseConfig,
  plannedMinutes,
  responsePayloads,
  schedulePhases,
  sectionInput,
  SLIDE_TYPES,
  type RunState,
  type SlideType,
  type TurnsState,
} from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAccess } from './access.ts';
import { MAX_HIRES_BYTES, MAX_IMAGE_BYTES, newPublicId, withAssetIds } from './assets.ts';
import { MAX_FILE_BYTES, MAX_PRESENTATION_FILE_BYTES, withFileIds } from './files.ts';
import { accountOf, requireHost } from './auth.ts';
import { exec, json, one, query, transaction, type Conn, type Db } from './db.ts';
import { ensureFits } from './slideLimits.ts';
import { SCHEDULE_COLUMNS, scheduleFromRow, scheduleValues, type ScheduleRow } from './schedule.ts';

/**
 * Präsentationen als Datei exportieren und wieder importieren – mit Folien,
 * Sprechernotizen, Bildern, Branding und allen Durchführungen samt Antworten,
 * Beiträgen und Kartenwand. Format: gzip-komprimiertes JSON (`.takepart`).
 *
 * Nie exportiert: Teilnehmer-Tokens, Codes, Anzeige-, Freigabe- und Protokoll-Links – sie
 * sind Zugriffsrechte. Importierte Durchführungen sind immer beendet; alle IDs
 * werden neu vergeben und die Verweise darauf (Live-Zustand, Kartenschlüssel)
 * umgeschrieben.
 */

const gunzip = promisify(gunzipCb);

export const FORMAT = 'takepart';
export const FORMAT_VERSION = 1;
/**
 * Bilder liegen base64-kodiert in der Datei; große Foliensätze brauchen Platz. Grenze ist der
 * V8-Heap (im Container mit 2 GiB etwa 1 GB): Ein Import hält entpackten Text und geparsten Baum,
 * mit einem Zeichen über U+00FF im Text doppelt so breit. Gemessen (node:22-alpine, -m 2g, zwei
 * Importe gleichzeitig): 248 MB entpackt bis 999 MB Heap, 184 MB bis 742 MB Heap / 1,5 GB RSS.
 */
const MAX_IMPORT_BYTES = 192 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 192 * 1024 * 1024;
/** Je Durchführung: serialisiert (JSON) und Zeilen je Liste – gilt beim Import und beim Export */
export const MAX_RUN_BYTES = 50 * 1024 * 1024;
export const MAX_RUN_ROWS = 200_000;
/** Gleichzeitige Importe/Exporte je Konto und im ganzen Prozess */
const IMPORTS_PER_ACCOUNT = 1;
const IMPORTS_PER_PROCESS = 2;
const EXPORTS_PER_ACCOUNT = 2;
const EXPORTS_PER_PROCESS = 4;
/** Base64 in Scheiben (Vielfaches von 3 Bytes, damit die Teile ohne Füllzeichen aneinanderpassen) */
const BASE64_SLICE = 768 * 1024;

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** Eigene, deutsche Meldungen des Schemas – nur diese bekommt die Nutzerin zu sehen */
const ownMessages = new Set<string>();
const own = (message: string) => (ownMessages.add(message), message);

const id = z.number().int().nonnegative();
const date = z.string().nullable();
/** Base64-Feld für höchstens `bytes` dekodierte Bytes – geprüft an der Länge, vor dem Dekodieren */
const base64Max = (bytes: number, what: string) =>
  z
    .string()
    .max(4 * Math.ceil(bytes / 3), own(`${what} in der Datei ist zu groß (höchstens ${mb(bytes)})`))
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Ungültige Bilddaten');
const rows = <T extends z.ZodType>(item: T) =>
  z.array(item).max(MAX_RUN_ROWS, own(`Eine Durchführung in der Datei ist zu groß (höchstens ${MAX_RUN_ROWS} Einträge je Art)`));

/** Größe einer Durchführung, wie sie in der Datei steht – Import und Export messen gleich */
export const runTooLarge = (serialized: string) => Buffer.byteLength(serialized) > MAX_RUN_BYTES;
const RUN_TOO_LARGE = own(`Eine Durchführung in der Datei ist zu groß (höchstens ${mb(MAX_RUN_BYTES)})`);

const fileSchema = z.object({
  format: z.literal(FORMAT, { error: 'Das ist keine TakePart-Datei' }),
  version: z.number().int().max(FORMAT_VERSION, { error: 'Die Datei stammt aus einer neueren TakePart-Version' }),
  presentation: z.object({
    title: z.string().trim().min(1).max(200),
    shareSlides: z.boolean(),
    targetMinutes: z.number().int().min(1).max(600).nullable(),
    /** QR-Code bei Verbindungsabbrüchen (optional, fehlt = Standard) */
    rejoinHint: rejoinHintSchema.optional(),
    /** Anonymer Beamer (optional, fehlt = aus) */
    anonymous: z.boolean().optional(),
  }),
  brand: z
    .object({
      name: z.string().trim().min(1).max(100),
      accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      chart: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      logo: base64Max(LOGO_MAX_BYTES, 'Das Logo').nullable(),
      logoType: z.string().max(40).nullable(),
    })
    .nullable(),
  assets: z
    .array(
      z.object({
        id: z.string(),
        mime: z.string().max(40),
        width: z.number().int().min(1).max(10000),
        height: z.number().int().min(1).max(10000),
        // Grenzen wie beim Hochladen (assets.ts)
        data: base64Max(MAX_IMAGE_BYTES, 'Ein Folienbild'),
        thumb: base64Max(MAX_IMAGE_BYTES, 'Ein Vorschaubild').nullable(),
        thumbMime: z.string().max(40).nullable(),
        // Druckbild und Textebene (seit 014, optional – ältere Dateien haben sie nicht)
        hires: base64Max(MAX_HIRES_BYTES, 'Ein Druckbild').nullable().optional(),
        hiresMime: z.string().max(40).nullable().optional(),
        text: z.unknown().optional(),
      }),
    )
    // je Folie höchstens Folienbild und Startbild
    .max(2000, own('Die Datei enthält zu viele Bilder')),
  // Dateien der Datei-Folien (seit 022, optional – ältere Dateien haben keine)
  files: z
    .array(z.object({ id: z.string(), name: z.string().trim().min(1).max(200), data: base64Max(MAX_FILE_BYTES, 'Eine Datei') }))
    .max(500)
    .optional(),
  slides: z
    .array(
      z.object({
        id,
        type: z.enum(SLIDE_TYPES),
        config: z.unknown(),
        notes: z.string().max(20000).nullable(),
        // Ablaufplan – optional, damit ältere Dateien gültig bleiben
        plannedMinutes: plannedMinutes.optional(),
        phases: schedulePhases.optional(),
        autoCountdown: z.boolean().optional(),
        // Abschnitt, der an dieser Folie beginnt – optional wie der Ablaufplan
        section: sectionInput.optional(),
        // Ausgeblendet (beim Blättern übersprungen) – optional, ältere Dateien kennen es nicht
        skipped: z.boolean().optional(),
      }),
    )
    .max(MAX_SLIDES_PER_PRESENTATION),
  runs: z
    .array(
      z.object({
        startedAt: date,
        endedAt: date,
        state: z.record(z.string(), z.unknown()),
        participants: rows(z.object({ id, name: z.string().max(60).nullable(), createdAt: date })),
        groups: rows(
          z.object({
            id,
            board: z.string().max(60),
            name: z.string().max(120),
            position: z.number().int(),
            participantId: id.nullable(),
            createdAt: date,
          }),
        ),
        posts: rows(
          z.object({
            id,
            slideId: id,
            participantId: id.nullable(),
            authorName: z.string().max(60).nullable(),
            text: z.string().max(500),
            columnIndex: z.number().int().min(0).max(255).nullable(),
            groupId: id.nullable(),
            /** Breakout: Arbeitsgruppe (Index der mit exportierten Einteilung); fehlt in älteren Dateien */
            team: z.number().int().min(0).max(1000).nullable().default(null),
            status: z.enum(['pending', 'visible', 'hidden', 'answered']),
            votes: z.number().int().nonnegative(),
            createdAt: date,
          }),
        ),
        votes: rows(z.object({ postId: id, participantId: id })),
        responses: rows(
          z.object({ slideId: id, participantId: id, round: z.number().int(), payload: z.unknown(), createdAt: date, updatedAt: date }),
        ),
        places: rows(
          z.object({
            slideId: id,
            target: z.string().max(12),
            lane: z.number().int().min(0).max(255).nullable(),
            cell: z.number().int().min(0).max(255).nullable(),
            position: z.number().int(),
            fields: z.array(z.string()).nullable(),
          }),
        ),
        /** Protokollnotizen der Moderation – fehlt in älteren Dateien */
        notes: rows(z.object({ slideId: id, text: z.string().max(10000) })).default([]),
        /** Wer welche Unterlagen geöffnet hat – fehlt in älteren Dateien */
        downloads: rows(z.object({ participantId: id, slideId: id, item: z.string().max(40) })).default([]),
      }),
    )
    .max(5000, own('Die Datei enthält zu viele Durchführungen')),
});

export type ExportFile = z.infer<typeof fileSchema>;
type IdMap = Map<number, number>;

/** Kartenschlüssel `c<postId>` / `g<groupId>` auf die neuen IDs umschreiben; null, wenn es das Ziel nicht mehr gibt. */
export function remapBoardKey(key: string, posts: IdMap, groups: IdMap): string | null {
  const match = /^([cg])(\d+)$/.exec(key);
  if (!match) return null;
  const next = (match[1] === 'c' ? posts : groups).get(Number(match[2]));
  return next ? `${match[1]}${next}` : null;
}

function remapKeys<T>(record: Record<string, T> | undefined, map: (key: string) => string | null): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(record ?? {})) {
    const next = map(key);
    if (next !== null) out[next] = value;
  }
  return out;
}

/** Reihum auf neue Teilnehmer-IDs; fehlende Personen fallen heraus, nichts mehr auf dem Beamer */
function remapTurns(turns: TurnsState, participants: IdMap): TurnsState {
  const mapped = { ...turns, order: turns.order.map((id) => participants.get(id) ?? -1) };
  return { ...liveTurns(mapped, { has: (id) => id >= 0 }), shown: false };
}

/** Live-Zustand einer Durchführung auf neue Folien-, Beitrags- und Teilnehmer-IDs umschreiben. */
export function remapState(state: RunState, slides: IdMap, posts: IdMap, participants: IdMap = new Map()): RunState {
  const slideKey = (key: string) => {
    const next = slides.get(Number(key));
    return next ? String(next) : null;
  };
  return {
    ...state,
    slideId: state.slideId === null ? null : (slides.get(state.slideId) ?? null),
    spotlight: state.spotlight === null ? null : (posts.get(state.spotlight) ?? null),
    locked: (state.locked ?? []).flatMap((sid) => slides.get(sid) ?? []),
    downloads: state.downloads?.flatMap((sid) => slides.get(sid) ?? []),
    quiz: remapKeys(state.quiz, slideKey),
    sentence: remapKeys(state.sentence, slideKey),
    build: state.build ? remapKeys(state.build, slideKey) : undefined,
    boardRights: state.boardRights ? remapKeys(state.boardRights, slideKey) : undefined,
    teamPools: state.teamPools ? remapKeys(state.teamPools, slideKey) : undefined,
    teams: state.teams
      ? Object.fromEntries(
          Object.entries(remapKeys(state.teams, slideKey)).map(([k, teams]) => [
            k,
            teams.map((ids) => ids.flatMap((id) => participants.get(id) ?? [])),
          ]),
        )
      : undefined,
    teamDone: state.teamDone ? remapKeys(state.teamDone, slideKey) : undefined,
    // Reihum: Teilnehmer-IDs umschreiben, „dran“ bleibt bei derselben Person
    turns: state.turns ? remapTurns(state.turns, participants) : undefined,
    // Beendete Durchführung: keine laufenden Anzeigen übernehmen
    countdown: null,
    callback: null,
    announcement: null,
    blank: null,
    pause: null,
    pauseVotes: undefined,
    // Hilferufe der Aufgaben-Folie gelten nur während der Durchführung (Schlüssel enthalten Teilnehmer-IDs)
    taskHelp: undefined,
  };
}

/** Antworten der Kartenwand (Punkte, Einschätzungen, Einordnungen) verweisen auf Karten und Gruppen. */
export function remapPayload(payload: unknown, posts: IdMap, groups: IdMap): unknown {
  if (typeof payload !== 'object' || payload === null) return payload;
  const p = payload as { dots?: Record<string, number>; ratings?: Record<string, unknown>; picks?: Record<string, number[]> };
  if (!p.dots && !p.ratings && !p.picks) return payload;
  const key = (k: string) => remapBoardKey(k, posts, groups);
  return {
    ...p,
    ...(p.dots && { dots: remapKeys(p.dots, key) }),
    ...(p.ratings && { ratings: remapKeys(p.ratings, key) }),
    ...(p.picks && { picks: remapKeys(p.picks, key) }),
  };
}

/** Gespeicherte Quiz-Antwort (`QuizAnswer`): Auswahl plus beim Abgeben berechnete Punkte */
const storedQuizAnswer = responsePayloads.quiz.extend({
  correct: z.boolean(),
  points: z.number().int().min(0),
  ms: z.number().min(0),
});

/**
 * Antwort aus der Datei nur in der Form, in der TakePart sie selbst speichert (Schema des
 * Folientyps, nicht die Folienkonfiguration – die kann sich seit der Durchführung geändert
 * haben); sonst `null`, die Zeile fällt weg. Auswertungen rechnen mit diesen Werten, etwa
 * mit der Bewertung als Index.
 */
export function importedPayload(type: SlideType, payload: unknown): unknown {
  if (!isResponseType(type)) return null;
  const schema: z.ZodType = type === 'quiz' ? storedQuizAnswer : responsePayloads[type];
  const parsed = schema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** ISO-Zeit aus der Datei → DATETIME für MariaDB (UTC); ungültige Angaben werden „jetzt“ */
const sqlDate = (value: string | null) => {
  const d = value ? new Date(value) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
};

/** Export, der vor dem ersten Byte abgelehnt wird (eine Durchführung ist zu groß) */
export class ExportError extends Error {}

/**
 * Was ein Export enthält – nur Kennungen und Kopfdaten. Die Inhalte liest `exportChunks`
 * Stück für Stück, damit nie alle Bilder und Durchführungen zugleich im Speicher liegen.
 */
export interface ExportPlan {
  presentationId: number;
  head: { presentation: ExportFile['presentation']; brand: ExportFile['brand'] };
  assets: number[];
  files: number[];
  slides: number[];
  runs: number[];
}

/** Grob geschätzte Mindestgröße (JSON) je Zeile einer Liste – für die Prüfung vor dem Export */
const ROW_BYTES = { participants: 30, groups: 70, posts: 130, votes: 30, responses: 70, places: 60, notes: 20, downloads: 40, state: 0 };

/**
 * Durchführung vor dem Export prüfen: Zeilen je Liste genau, Größe als untere Schätzung aus den
 * Längen in der Datenbank (JSON-Spalten mit 0,8, MySQL speichert sie mit Leerzeichen). Was hier
 * durchgeht und beim Schreiben doch über `MAX_RUN_BYTES` kommt, bricht den Export ab – so entsteht
 * nie eine Datei, die der Import ablehnt.
 */
async function checkRunSize(db: Db, runId: number): Promise<boolean> {
  const counts = await query<{ t: keyof typeof ROW_BYTES; n: number | string; bytes: number | string | null }>(
    db,
    `SELECT 'participants' AS t, COUNT(*) AS n, SUM(COALESCE(LENGTH(name), 0)) AS bytes FROM participants WHERE run_id = ?
     UNION ALL SELECT 'groups', COUNT(*), SUM(LENGTH(board) + LENGTH(name)) FROM board_groups WHERE run_id = ?
     UNION ALL SELECT 'posts', COUNT(*), SUM(LENGTH(text) + COALESCE(LENGTH(author_name), 0)) FROM posts WHERE run_id = ?
     UNION ALL SELECT 'votes', COUNT(*), 0 FROM post_votes v JOIN posts p ON p.id = v.post_id WHERE p.run_id = ?
     UNION ALL SELECT 'responses', COUNT(*), SUM(LENGTH(payload)) * 0.8 FROM responses WHERE run_id = ?
     UNION ALL SELECT 'places', COUNT(*), SUM(COALESCE(LENGTH(fields), 0)) * 0.8 FROM board_places WHERE run_id = ?
     UNION ALL SELECT 'notes', COUNT(*), SUM(LENGTH(text)) FROM run_notes WHERE run_id = ?
     UNION ALL SELECT 'downloads', COUNT(*), SUM(LENGTH(item)) FROM downloads WHERE run_id = ?
     UNION ALL SELECT 'state', 0, LENGTH(state) * 0.8 FROM runs WHERE id = ?`,
    Array(9).fill(runId),
  );
  let bytes = 0;
  for (const c of counts) {
    const n = Number(c.n);
    if (n > MAX_RUN_ROWS) return false;
    bytes += n * ROW_BYTES[c.t] + Number(c.bytes ?? 0);
  }
  return bytes <= MAX_RUN_BYTES;
}

export async function planExport(db: Db, presentationId: number): Promise<ExportPlan> {
  const pres = await one<{
    title: string;
    share_slides: number;
    target_minutes: number | null;
    brand_id: number | null;
    rejoin_hint: string | null;
    anonymous: number;
  }>(db, 'SELECT title, share_slides, target_minutes, brand_id, rejoin_hint, anonymous FROM presentations WHERE id = ?', [presentationId]);
  if (!pres) throw new Error('Präsentation nicht gefunden');
  const brand = pres.brand_id
    ? await one<{ name: string; accent: string; chart: string; logo: Buffer | null; logo_type: string | null }>(
        db,
        'SELECT name, accent, chart, logo, logo_type FROM brands WHERE id = ?',
        [pres.brand_id],
      )
    : undefined;
  const ids = async (sql: string) => (await query<{ id: number }>(db, sql, [presentationId])).map((r) => r.id);
  // Nur Bilder, die eine Folie verwendet – ältere Stände für Versionen bleiben draußen
  const assets = await ids(
    `SELECT a.id FROM assets a
      WHERE a.presentation_id = ?
        AND EXISTS (SELECT 1 FROM slides s WHERE s.presentation_id = a.presentation_id AND s.type = 'image'
                     AND (JSON_VALUE(s.config, '$.asset') = a.public_id OR JSON_VALUE(s.config, '$.builds.startImage') = a.public_id))
      ORDER BY a.id`,
  );
  // Nur Dateien, die eine Datei-Folie verwendet
  const files = await ids(
    `SELECT f.id FROM files f
      WHERE f.presentation_id = ?
        AND EXISTS (SELECT 1 FROM slides s WHERE s.presentation_id = f.presentation_id AND s.type IN ('download', 'tasks')
                     AND JSON_SEARCH(s.config, 'one', f.public_id, NULL, '$.files[*].id') IS NOT NULL)
      ORDER BY f.id`,
  );
  const slides = await ids('SELECT id FROM slides WHERE presentation_id = ? ORDER BY position, id');
  const runs = await query<{ id: number; started_at: Date }>(
    db,
    'SELECT id, started_at FROM runs WHERE presentation_id = ? AND rehearsal = 0 ORDER BY started_at',
    [presentationId],
  );
  for (const run of runs) {
    if (!(await checkRunSize(db, run.id))) {
      const day = run.started_at.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
      throw new ExportError(`Die Durchführung vom ${day} ist zu groß für den Export (höchstens ${mb(MAX_RUN_BYTES)} je Durchführung)`);
    }
  }
  return {
    presentationId,
    head: {
      presentation: {
        title: pres.title,
        shareSlides: !!pres.share_slides,
        targetMinutes: pres.target_minutes,
        ...(pres.rejoin_hint && { rejoinHint: parseRejoinHint(json(pres.rejoin_hint)) }),
        ...(pres.anonymous ? { anonymous: true } : {}),
      },
      brand: brand
        ? {
            name: brand.name,
            accent: brand.accent,
            chart: brand.chart,
            logo: brand.logo?.toString('base64') ?? null,
            logoType: brand.logo_type,
          }
        : null,
    },
    assets,
    files,
    slides,
    runs: runs.map((r) => r.id),
  };
}

/** Base64 eines Blobs als JSON-Wert in Scheiben; `null` bleibt `null` */
function* base64Value(data: Buffer | null): Generator<string> {
  if (data === null) {
    yield 'null';
    return;
  }
  yield '"';
  for (let at = 0; at < data.length; at += BASE64_SLICE) yield data.subarray(at, at + BASE64_SLICE).toString('base64');
  yield '"';
}

/** Zeile, die der Plan gesehen hat, ist verschwunden – lieber abbrechen als eine unvollständige Datei liefern */
const vanished = (what: string) => new Error(`Export: ${what} während des Exports gelöscht`);

/**
 * Die `.takepart`-Datei als JSON-Text in Stücken – Byte für Byte so, wie früher `JSON.stringify`
 * der ganzen Datei (gleiche Reihenfolge der Schlüssel). Je Bild, Datei, Folie und Durchführung
 * eine Abfrage (Kennung plus Präsentation), Bilder in base64-Scheiben.
 */
export async function* exportChunks(db: Db, plan: ExportPlan): AsyncGenerator<string> {
  const pid = plan.presentationId;
  const J = JSON.stringify;
  yield `{"format":${J(FORMAT)},"version":${J(FORMAT_VERSION)},"presentation":${J(plan.head.presentation)},"brand":${J(plan.head.brand)},"assets":[`;

  for (const [i, assetId] of plan.assets.entries()) {
    const a = await one<{
      public_id: string;
      mime: string;
      width: number;
      height: number;
      data: Buffer;
      thumb: Buffer | null;
      thumb_mime: string | null;
      hires: Buffer | null;
      hires_mime: string | null;
      text_layer: string | null;
    }>(
      db,
      `SELECT public_id, mime, width, height, data, thumb, thumb_mime, hires, hires_mime, text_layer
         FROM assets WHERE id = ? AND presentation_id = ?`,
      [assetId, pid],
    );
    if (!a) throw vanished('Bild');
    yield `${i ? ',' : ''}{"id":${J(a.public_id)},"mime":${J(a.mime)},"width":${J(a.width)},"height":${J(a.height)},"data":`;
    yield* base64Value(a.data);
    yield ',"thumb":';
    yield* base64Value(a.thumb);
    yield `,"thumbMime":${J(a.thumb_mime)},"hires":`;
    yield* base64Value(a.hires);
    yield `,"hiresMime":${J(a.hires_mime)}`;
    const text = a.text_layer ? json<unknown>(a.text_layer) : undefined;
    if (text !== undefined) yield `,"text":${J(text)}`;
    yield '}';
  }

  yield '],"files":[';
  for (const [i, fileId] of plan.files.entries()) {
    const f = await one<{ public_id: string; name: string; data: Buffer }>(
      db,
      'SELECT public_id, name, data FROM files WHERE id = ? AND presentation_id = ?',
      [fileId, pid],
    );
    if (!f) throw vanished('Datei');
    yield `${i ? ',' : ''}{"id":${J(f.public_id)},"name":${J(f.name)},"data":`;
    yield* base64Value(f.data);
    yield '}';
  }

  yield '],"slides":[';
  for (const [i, slideId] of plan.slides.entries()) {
    const s = await one<
      ScheduleRow & { id: number; type: SlideType; config: string; notes: string | null; section: string | null; skipped: number }
    >(db, `SELECT id, type, config, notes, section, skipped, ${SCHEDULE_COLUMNS} FROM slides WHERE id = ? AND presentation_id = ?`, [
      slideId,
      pid,
    ]);
    if (!s) throw vanished('Folie');
    const schedule = scheduleFromRow(s);
    yield (i ? ',' : '') +
      J({
        id: s.id,
        type: s.type,
        config: json(s.config),
        notes: s.notes,
        ...(schedule.plannedMinutes !== null && { plannedMinutes: schedule.plannedMinutes }),
        ...(schedule.phases.length > 0 && { phases: schedule.phases }),
        ...(schedule.autoCountdown && { autoCountdown: true }),
        ...(s.section && { section: s.section }),
        ...(s.skipped === 1 && { skipped: true }),
      });
  }

  yield '],"runs":[';
  for (const [i, runId] of plan.runs.entries()) {
    const run = await exportRun(db, runId, pid);
    if (!run) throw vanished('Durchführung');
    const text = J(run);
    if (runTooLarge(text)) throw new Error(`Export: Durchführung ${runId} ist größer als ${mb(MAX_RUN_BYTES)}`);
    yield (i ? ',' : '') + text;
  }
  yield ']}';
}

/** Eine Durchführung mit allen Zeilen – höchstens `MAX_RUN_BYTES` (vorher geprüft) */
async function exportRun(db: Db, runId: number, presentationId: number): Promise<ExportFile['runs'][number] | null> {
  const run = await one<{ id: number; state: string; started_at: Date; ended_at: Date | null }>(
    db,
    'SELECT id, state, started_at, ended_at FROM runs WHERE id = ? AND presentation_id = ?',
    [runId, presentationId],
  );
  if (!run) return null;
  const participants = await query<{ id: number; name: string | null; created_at: Date }>(
    db,
    'SELECT id, name, created_at FROM participants WHERE run_id = ? ORDER BY id',
    [run.id],
  );
  const groups = await query<{
    id: number;
    board: string;
    name: string;
    position: number;
    participant_id: number | null;
    created_at: Date;
  }>(db, 'SELECT id, board, name, position, participant_id, created_at FROM board_groups WHERE run_id = ? ORDER BY id', [run.id]);
  const posts = await query<{
    id: number;
    slide_id: number;
    participant_id: number | null;
    author_name: string | null;
    text: string;
    column_index: number | null;
    group_id: number | null;
    team: number | null;
    status: 'pending' | 'visible' | 'hidden' | 'answered';
    votes: number;
    created_at: Date;
  }>(
    db,
    `SELECT id, slide_id, participant_id, author_name, text, column_index, group_id, team, status, votes, created_at
       FROM posts WHERE run_id = ? ORDER BY id`,
    [run.id],
  );
  const votes = await query<{ post_id: number; participant_id: number }>(
    db,
    'SELECT v.post_id, v.participant_id FROM post_votes v JOIN posts p ON p.id = v.post_id WHERE p.run_id = ?',
    [run.id],
  );
  const responses = await query<{
    slide_id: number;
    participant_id: number;
    round: number;
    payload: string;
    created_at: Date;
    updated_at: Date;
  }>(db, 'SELECT slide_id, participant_id, round, payload, created_at, updated_at FROM responses WHERE run_id = ? ORDER BY id', [run.id]);
  const places = await query<{
    slide_id: number;
    target: string;
    lane: number | null;
    cell: number | null;
    position: number;
    fields: string | null;
  }>(db, 'SELECT slide_id, target, lane, cell, position, fields FROM board_places WHERE run_id = ?', [run.id]);
  const notes = await query<{ slide_id: number; text: string }>(db, 'SELECT slide_id, text FROM run_notes WHERE run_id = ?', [run.id]);
  const downloads = await query<{ participant_id: number; slide_id: number; item: string }>(
    db,
    'SELECT participant_id, slide_id, item FROM downloads WHERE run_id = ?',
    [run.id],
  );
  return {
    startedAt: iso(run.started_at),
    endedAt: iso(run.ended_at),
    state: json<Record<string, unknown>>(run.state),
    participants: participants.map((p) => ({ id: p.id, name: p.name, createdAt: iso(p.created_at) })),
    groups: groups.map((g) => ({
      id: g.id,
      board: g.board,
      name: g.name,
      position: g.position,
      participantId: g.participant_id,
      createdAt: iso(g.created_at),
    })),
    posts: posts.map((p) => ({
      id: p.id,
      slideId: p.slide_id,
      participantId: p.participant_id,
      authorName: p.author_name,
      text: p.text,
      columnIndex: p.column_index,
      groupId: p.group_id,
      team: p.team,
      status: p.status,
      votes: Number(p.votes),
      createdAt: iso(p.created_at),
    })),
    votes: votes.map((v) => ({ postId: v.post_id, participantId: v.participant_id })),
    responses: responses.map((r) => ({
      slideId: r.slide_id,
      participantId: r.participant_id,
      round: r.round,
      payload: json(r.payload),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    })),
    places: places.map((p) => ({
      slideId: p.slide_id,
      target: p.target,
      lane: p.lane,
      cell: p.cell,
      position: p.position,
      fields: p.fields ? json<string[]>(p.fields) : null,
    })),
    notes: notes.map((n) => ({ slideId: n.slide_id, text: n.text })),
    downloads: downloads.map((d) => ({ participantId: d.participant_id, slideId: d.slide_id, item: d.item })),
  };
}

export class ImportError extends Error {}

/** Branding des importierenden Kontos mit gleichem Namen und gleichen Farben wiederverwenden, sonst anlegen. */
async function importBrand(conn: Conn, userId: number, brand: NonNullable<ExportFile['brand']>): Promise<number> {
  const existing = await one<{ id: number }>(conn, 'SELECT id FROM brands WHERE user_id = ? AND name = ? AND accent = ? AND chart = ?', [
    userId,
    brand.name,
    brand.accent,
    brand.chart,
  ]);
  if (existing) return existing.id;
  const logo = brand.logo && brand.logoType ? Buffer.from(brand.logo, 'base64') : null;
  const result = await exec(conn, 'INSERT INTO brands (user_id, name, accent, chart, logo, logo_type) VALUES (?, ?, ?, ?, ?, ?)', [
    userId,
    brand.name,
    brand.accent,
    brand.chart,
    logo,
    logo ? brand.logoType : null,
  ]);
  return result.insertId;
}

export async function importPresentation(db: Db, userId: number, file: ExportFile): Promise<number> {
  return transaction(db, async (conn) => {
    const brandId = file.brand ? await importBrand(conn, userId, file.brand) : null;
    const pres = await exec(
      conn,
      'INSERT INTO presentations (user_id, title, brand_id, share_slides, target_minutes, rejoin_hint, anonymous) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        userId,
        file.presentation.title,
        brandId,
        file.presentation.shareSlides ? 1 : 0,
        file.presentation.targetMinutes,
        file.presentation.rejoinHint ? JSON.stringify(file.presentation.rejoinHint) : null,
        file.presentation.anonymous ? 1 : 0,
      ],
    );
    const presentationId = pres.insertId;

    // Bilder bekommen neue Kennungen – sie sind zugleich Zugriffsrechte.
    const assets = new Map<string, string>();
    for (const a of file.assets) {
      const publicId = newPublicId();
      await exec(
        conn,
        `INSERT INTO assets (presentation_id, public_id, mime, width, height, data, thumb, thumb_mime, hires, hires_mime, text_layer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          presentationId,
          publicId,
          a.mime,
          a.width,
          a.height,
          Buffer.from(a.data, 'base64'),
          a.thumb ? Buffer.from(a.thumb, 'base64') : null,
          a.thumb ? a.thumbMime : null,
          a.hires ? Buffer.from(a.hires, 'base64') : null,
          a.hires ? (a.hiresMime ?? null) : null,
          cleanTextRuns(a.text).length ? JSON.stringify(cleanTextRuns(a.text)) : null,
        ],
      );
      assets.set(a.id, publicId);
    }

    // Dateien ebenso mit neuen Kennungen
    const fileIds = new Map<string, string>();
    let fileBytes = 0;
    for (const f of file.files ?? []) {
      const data = Buffer.from(f.data, 'base64');
      fileBytes += data.length;
      if (fileBytes > MAX_PRESENTATION_FILE_BYTES) throw new ImportError('Die Datei enthält zu viele Unterlagen zum Herunterladen');
      const publicId = newPublicId();
      await exec(conn, 'INSERT INTO files (presentation_id, public_id, name, size, data) VALUES (?, ?, ?, ?, ?)', [
        presentationId,
        publicId,
        f.name,
        data.length,
        data,
      ]);
      fileIds.set(f.id, publicId);
    }

    const slides: IdMap = new Map();
    const slideTypes = new Map<number, SlideType>();
    for (const [position, s] of file.slides.entries()) {
      let config: Record<string, unknown>;
      try {
        const raw = s.config as Record<string, unknown>;
        config = parseConfig(
          s.type,
          s.type === 'image'
            ? withAssetIds(raw, (id) => assets.get(id))
            : hasDownloads(s)
              ? withFileIds(raw, (id) => fileIds.get(id))
              : raw,
        );
      } catch {
        throw new ImportError(`Folie ${position + 1} ist ungültig`);
      }
      const schedule = { plannedMinutes: s.plannedMinutes ?? null, phases: s.phases ?? [], autoCountdown: s.autoCountdown ?? false };
      const result = await exec(
        conn,
        `INSERT INTO slides (presentation_id, position, type, config, notes, ${SCHEDULE_COLUMNS}, section, skipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          presentationId,
          position,
          s.type,
          JSON.stringify(config),
          s.notes || null,
          ...scheduleValues(schedule),
          s.section ?? null,
          s.skipped ? 1 : 0,
        ],
      );
      slides.set(s.id, result.insertId);
      slideTypes.set(s.id, s.type);
    }

    for (const run of file.runs) {
      const startedAt = sqlDate(run.startedAt);
      // Vorläufiger Zustand – die Beitrags-IDs für das Rampenlicht kennen wir erst nach den Beiträgen.
      const result = await exec(
        conn,
        'INSERT INTO runs (presentation_id, code, display_token, state, started_at, ended_at) VALUES (?, NULL, ?, ?, ?, ?)',
        // Lief sie beim Export noch, gilt sie jetzt als beendet.
        [presentationId, randomBytes(24).toString('base64url'), '{}', startedAt, sqlDate(run.endedAt)],
      );
      const runId = result.insertId;

      const participants: IdMap = new Map();
      for (const p of run.participants) {
        const r = await exec(conn, 'INSERT INTO participants (run_id, token, name, created_at) VALUES (?, ?, ?, ?)', [
          runId,
          randomBytes(24).toString('base64url').slice(0, 32),
          p.name,
          sqlDate(p.createdAt),
        ]);
        participants.set(p.id, r.insertId);
      }
      const person = (pid: number | null) => (pid === null ? null : (participants.get(pid) ?? null));

      const groups: IdMap = new Map();
      for (const g of run.groups) {
        const r = await exec(
          conn,
          'INSERT INTO board_groups (run_id, board, name, position, participant_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [runId, g.board, g.name, g.position, person(g.participantId), sqlDate(g.createdAt)],
        );
        groups.set(g.id, r.insertId);
      }

      const posts: IdMap = new Map();
      for (const p of run.posts) {
        const slideId = slides.get(p.slideId);
        if (!slideId) continue;
        const r = await exec(
          conn,
          `INSERT INTO posts (run_id, slide_id, participant_id, author_name, text, column_index, group_id, team, status, votes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            runId,
            slideId,
            person(p.participantId),
            p.authorName,
            p.text,
            p.columnIndex,
            p.groupId === null ? null : (groups.get(p.groupId) ?? null),
            p.team,
            p.status,
            p.votes,
            sqlDate(p.createdAt),
          ],
        );
        posts.set(p.id, r.insertId);
      }

      for (const v of run.votes) {
        const postId = posts.get(v.postId);
        const participantId = participants.get(v.participantId);
        if (postId && participantId) {
          await exec(conn, 'INSERT IGNORE INTO post_votes (post_id, participant_id) VALUES (?, ?)', [postId, participantId]);
        }
      }

      for (const r of run.responses) {
        const slideId = slides.get(r.slideId);
        const participantId = participants.get(r.participantId);
        if (!slideId || !participantId) continue;
        const payload = importedPayload(slideTypes.get(r.slideId)!, r.payload);
        if (payload === null) continue;
        await exec(
          conn,
          'INSERT IGNORE INTO responses (run_id, slide_id, participant_id, round, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            runId,
            slideId,
            participantId,
            r.round,
            JSON.stringify(remapPayload(payload, posts, groups)),
            sqlDate(r.createdAt),
            sqlDate(r.updatedAt),
          ],
        );
      }

      for (const p of run.places) {
        const slideId = slides.get(p.slideId);
        const target = remapBoardKey(p.target, posts, groups);
        if (!slideId || !target) continue;
        await exec(
          conn,
          'INSERT IGNORE INTO board_places (run_id, slide_id, target, lane, cell, position, fields) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [runId, slideId, target, p.lane, p.cell, p.position, p.fields ? JSON.stringify(p.fields) : null],
        );
      }

      for (const n of run.notes) {
        const slideId = slides.get(n.slideId);
        if (slideId && n.text.trim())
          await exec(conn, 'INSERT IGNORE INTO run_notes (run_id, slide_id, text) VALUES (?, ?, ?)', [runId, slideId, n.text]);
      }

      // Dateien bekommen neue Kennungen – der Schlüssel „f:<Kennung>“ zieht mit; Links (Prüfsumme der Adresse) bleiben
      for (const d of run.downloads) {
        const slideId = slides.get(d.slideId);
        const participantId = participants.get(d.participantId);
        const item = d.item.startsWith('f:') ? (fileIds.has(d.item.slice(2)) ? `f:${fileIds.get(d.item.slice(2))}` : null) : d.item;
        if (slideId && participantId && item)
          await exec(conn, 'INSERT IGNORE INTO downloads (run_id, participant_id, slide_id, item) VALUES (?, ?, ?, ?)', [
            runId,
            participantId,
            slideId,
            item,
          ]);
      }

      const state = remapState(run.state as unknown as RunState, slides, posts, participants);
      await exec(conn, 'UPDATE runs SET state = ? WHERE id = ?', [JSON.stringify(state), runId]);
    }
    return presentationId;
  });
}

/** Dateiname ohne Zeichen, die Betriebssysteme oder der Header nicht mögen */
function fileName(title: string): string {
  const safe = title
    .replace(/[^\p{L}\p{N} _-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);
  return `${safe || 'praesentation'}.takepart`;
}

/**
 * Gleichzeitige Importe/Exporte begrenzen (nur im Speicher – nach einem Neustart läuft ohnehin keiner).
 * Belegt wird vor dem Lesen des Bodys; frei wird der Platz, wenn die Antwort geschlossen ist (fertig,
 * Fehler, Abbruch durch den Browser) und die Arbeit dahinter nicht mehr läuft.
 */
function slots(perAccount: number, perProcess: number) {
  const byAccount = new Map<number, number>();
  let total = 0;
  return (account: number): 'account' | 'process' | (() => void) => {
    const mine = byAccount.get(account) ?? 0;
    if (mine >= perAccount) return 'account';
    if (total >= perProcess) return 'process';
    byAccount.set(account, mine + 1);
    total++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      total--;
      const left = (byAccount.get(account) ?? 1) - 1;
      if (left > 0) byAccount.set(account, left);
      else byAccount.delete(account);
    };
  };
}

/** Belegter Platz einer Anfrage: frei erst, wenn die Antwort zu ist und `work` nicht mehr läuft */
interface Slot {
  closed: boolean;
  work: <T>(fn: () => Promise<T>) => Promise<T>;
}
const requestSlots = new WeakMap<FastifyRequest, Slot>();

function slotHook(take: ReturnType<typeof slots>, busyAccount: string, busyProcess: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.method === 'HEAD') return;
    const release = take(accountOf(request).id);
    if (release === 'account') return reply.code(429).send({ error: busyAccount });
    if (release === 'process') return reply.code(429).send({ error: busyProcess });
    let running = 0;
    const slot: Slot = {
      closed: false,
      work: async <T>(fn: () => Promise<T>): Promise<T> => {
        running++;
        try {
          return await fn();
        } finally {
          running--;
          if (slot.closed && running === 0) release();
        }
      },
    };
    reply.raw.once('close', () => {
      slot.closed = true;
      if (running === 0) release();
    });
    requestSlots.set(request, slot);
  };
}

const importSlots = slots(IMPORTS_PER_ACCOUNT, IMPORTS_PER_PROCESS);
const exportSlots = slots(EXPORTS_PER_ACCOUNT, EXPORTS_PER_PROCESS);

export function transferRoutes(app: FastifyInstance, db: Db) {
  // Ohne eigenes Limit am Parser: das große Limit gilt nur für die Import-Route.
  app.addContentTypeParser(['application/gzip', 'application/octet-stream'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  const takeExport = slotHook(
    exportSlots,
    'Es laufen schon zwei Exporte – bitte warte, bis einer fertig ist',
    'Gerade laufen viele Exporte – bitte gleich noch einmal versuchen',
  );

  // Exportieren darf, wer bearbeiten darf (Entscheidung: auch Mitbearbeitende ohne Moderationsrecht)
  app.get(
    '/api/presentations/:id/export',
    { preHandler: [...requireAccess(db, 'presentation', 'edit').preHandler, takeExport] },
    async (request, reply) => {
      const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
      const headers = (title: string) => {
        const name = fileName(title);
        return reply
          .header('Content-Type', 'application/gzip')
          .header(
            'Content-Disposition',
            `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
          )
          .header('Cache-Control', 'no-store');
      };
      // HEAD: nur die Kopfzeilen, ohne Export
      if (request.method === 'HEAD') {
        const pres = await one<{ title: string }>(db, 'SELECT title FROM presentations WHERE id = ?', [id]);
        return headers(pres?.title ?? '').send();
      }
      const slot = requestSlots.get(request)!;
      let plan: ExportPlan;
      try {
        plan = await slot.work(() => planExport(db, id));
      } catch (err) {
        if (err instanceof ExportError) return reply.code(400).send({ error: err.message });
        throw err;
      }
      if (slot.closed) return reply;
      // Ohne Content-Length: gzip entsteht beim Senden. Bricht der Export ab, schließt Fastify die
      // Verbindung (keine abgeschnittene, scheinbar vollständige Datei).
      const source = Readable.from(exportChunks(db, plan));
      const body = createGzip();
      reply.raw.once('close', () => source.destroy());
      void slot.work(() => pipeline(source, body).catch((err: unknown) => request.log.warn({ err }, 'Export abgebrochen')));
      return headers(plan.head.presentation.title).send(body);
    },
  );

  const takeImport = slotHook(
    importSlots,
    'Es läuft schon ein Import – bitte warte, bis er fertig ist',
    'Gerade laufen schon zwei Importe – bitte gleich noch einmal versuchen',
  );

  app.post(
    '/api/presentations/import',
    // Anmeldung und freier Platz schon vor dem Hochladen prüfen, damit niemand 192 MB umsonst schickt.
    { onRequest: [requireHost(db), takeImport], bodyLimit: MAX_IMPORT_BYTES, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const slot = requestSlots.get(request)!;
      if (slot.closed) return reply;
      return slot.work(async () => {
        let raw: unknown = request.body;
        if (!Buffer.isBuffer(raw)) return reply.code(415).send({ error: 'Bitte eine .takepart-Datei hochladen' });
        // Nicht länger festhalten als nötig: Datei, entpackter Text und geparster Baum nie alle zugleich
        (request as { body: unknown }).body = null;
        let parsed: unknown;
        try {
          // gzip erkennt man an den ersten beiden Bytes; unkomprimiertes JSON geht auch.
          let text: Buffer | string = raw[0] === 0x1f && raw[1] === 0x8b ? await gunzip(raw, { maxOutputLength: MAX_UNPACKED_BYTES }) : raw;
          raw = null;
          text = text.toString('utf8');
          parsed = JSON.parse(text);
        } catch (err) {
          if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
            return reply.code(400).send({ error: `Die Datei ist entpackt zu groß (höchstens ${mb(MAX_UNPACKED_BYTES)})` });
          return reply.code(400).send({ error: 'Die Datei lässt sich nicht lesen' });
        }
        const file = fileSchema.safeParse(parsed);
        parsed = null;
        if (!file.success) {
          const issue = file.error.issues[0];
          const mine = issue && (['format', 'version'].includes(String(issue.path[0])) || ownMessages.has(issue.message));
          return reply.code(400).send({ error: mine ? issue.message : 'Die Datei ist beschädigt oder unvollständig' });
        }
        if (file.data.runs.some((run) => runTooLarge(JSON.stringify(run)))) return reply.code(400).send({ error: RUN_TOO_LARGE });
        try {
          // Dieselben Grenzen wie beim Bearbeiten: 1000 Folien, 20 MB Inhalt samt Notizen
          ensureFits(file.data.slides);
          const id = await importPresentation(db, accountOf(request).id, file.data);
          return { id };
        } catch (err) {
          if (err instanceof ImportError) return reply.code(400).send({ error: err.message });
          throw err;
        }
      });
    },
  );
}
