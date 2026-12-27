import { randomBytes } from 'node:crypto';
import {
  boardOp,
  boardRights,
  cardEditInput,
  PARTICIPANT_BOARD_OPS,
  type ResponsePayloads,
  FINAL_RESPONSE_TYPES,
  isAnytimeSlide,
  qaSlideIds,
  sameName,
  uniqueName,
  isPostType,
  isResponseType,
  participantName,
  postInput,
  quizPoints,
  sentenceState,
  validateResponse,
  type QuizAnswer,
  type RunState,
} from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { exec, isDuplicateKey, json, one, query, transaction, type Db } from './db.ts';
import { applyBoardOp, collectSlideIds, loadBoard, targetsOf } from './board.ts';
import { teamForNewCard } from './breakout.ts';
import { CommandError } from './errors.ts';
import type { LiveHub } from './live.ts';
import { networkHash } from './network.ts';
import { loadRunState, saveRunState, withRunLock } from './runs.ts';
import { placeLatecomer } from './teams.ts';
import { pauseRoutes } from './pause.ts';
import { addressKey, NewEntryBudget, WindowCounter } from './joinGuard.ts';
import { pruneStaleEntries } from './unknown.ts';
import { effectiveQuiz, loadSlides } from './snapshot.ts';

/**
 * Teilnehmende melden sich nicht an. Beim Beitritt bekommen sie ein zufälliges
 * Token (im Browser gespeichert), das sie für die Dauer der Durchführung
 * wiedererkennt – damit gibt es eine Stimme pro Gerät.
 */

export const PARTICIPANT_HEADER = 'x-participant';
const MAX_POSTS_PER_SLIDE = 20;
/** Eigene Gruppen je Person und Wand – sonst legt jedes `group-add` eine weitere Zeile an */
const MAX_GROUPS_PER_BOARD = 20;
/** Alle Gruppen je Wand und Durchführung, egal von wem (ON DELETE SET NULL setzt so nichts zurück) */
const MAX_BOARD_GROUPS = 300;
/**
 * Schutz vor massenhaft angelegten Teilnehmenden (z. B. per Skript). Gezählt werden nur Einträge mit
 * Namen oder mindestens einer Verbindung (`connected_at`) – per Skript angelegte, nie verbundene
 * Tokens blockieren so keine echten Gäste. Ab dieser Zahl aller Zeilen räumt der Beitritt alte, nie
 * verbundene Einträge ohne Spuren (`pruneStaleEntries`, höchstens alle PRUNE_EVERY_MS je Durchführung).
 */
const MAX_PARTICIPANTS_PER_RUN = 5000;
/** Harte Grenze aller Zeilen je Durchführung (auch nie verbundene) – damit die Tabelle nicht unbegrenzt wächst */
const MAX_ENTRIES_PER_RUN = 20_000;
const PRUNE_EVERY_MS = 30_000;
const lastPrune = new Map<number, number>();
/**
 * Neue Einträge je Netz (`addressKey`) und Durchführung: 300 in einer gleitenden Minute. Der
 * schlimmste echte Fall ist ein Saal mit 300 Personen hinter einer Firmen-IP, die in der ersten
 * Minute beitreten – das passt ganz hinein. Wer darüber liegt, bekommt 429 mit `retryAfter` (Zeit
 * bis wieder Platz ist, höchstens 30 s) und `joinRun` versucht es von selbst erneut. Wiederkommen
 * mit gültigem Token zählt nicht. Nur im Speicher, höchstens 20.000 Schlüssel.
 */
const newEntries = new NewEntryBudget({ limit: 300, windowMs: 60_000, parts: 12, maxKeys: 20_000 });
/** Codes durchprobieren bremsen: falsche Codes pro Adresse (IPv4 genau, IPv6 je /64, `addressKey`) und Zeitfenster */
const MAX_FAILED_JOINS = 30;
const FAILED_JOIN_WINDOW_MS = 10 * 60 * 1000;
/**
 * Obergrenze gemerkter Adressen. Ist sie erreicht, fallen die ältesten heraus und dürfen
 * wieder von vorn zählen. Das nützt nur dem, der mehr Adressen hat, als hier Platz ist – und
 * der könnte schon ohne Verdrängen alle Codes in einem Zeitfenster durchprobieren:
 * 50.000 × MAX_FAILED_JOINS (30) = 1,5 Mio. ≥ 1 Mio. sechsstellige Codes (`newCode` in runs.ts).
 * Unter 33.334 (⌈1 Mio. / 30⌉) darf die Grenze deshalb nie sinken.
 */
const MAX_FAILED_JOIN_KEYS = 50_000;
/** Einfügereihenfolge = Ablaufreihenfolge (abgelaufene Einträge werden neu eingefügt). */
const failedJoins = new Map<string, { count: number; until: number }>();

function joinBlocked(ip: string): boolean {
  const entry = failedJoins.get(ip);
  if (!entry) return false;
  if (entry.until < Date.now()) {
    failedJoins.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILED_JOINS;
}

function recordFailedJoin(ip: string) {
  const now = Date.now();
  const entry = failedJoins.get(ip);
  if (entry && entry.until >= now) {
    entry.count++;
    return;
  }
  if (entry) failedJoins.delete(ip);
  // Nur vorn aufräumen: abgelaufene und – solange voll – die ältesten Einträge. Beim ersten
  // gültigen mit freiem Platz aufhören, so kostet jeder Aufruf im Mittel nur einen Schritt.
  for (const [key, e] of failedJoins) {
    if (e.until >= now && failedJoins.size < MAX_FAILED_JOIN_KEYS) break;
    failedJoins.delete(key);
  }
  failedJoins.set(ip, { count: 1, until: now + FAILED_JOIN_WINDOW_MS });
}

/**
 * Gemeinsames Rate-Budget für falsche Codes über alle Adressen: Wer viele IPv6-Netze hat,
 * kommt an der Sperre je Adresse vorbei. Ist das Budget einer Minute erschöpft, pausiert
 * jeder Beitritt per Code kurz (auch mit richtigem Code – sonst verriete der Erfolg den Code);
 * Wiederkommen mit gültigem Token bleibt frei. 3000/min = höchstens ~4,3 Mio. Versuche am Tag,
 * echte Vertipper liegen weit darunter.
 */
const MAX_FAILED_JOINS_PER_MINUTE = 3000;
/** Wartezeit in Sekunden, die der Client bei der Pause abwartet und dann von selbst erneut versucht */
const JOIN_PAUSE_SECONDS = 5;
const failedJoinsGlobal = new WindowCounter(60_000, 12);

/** Toleranz für Netzlaufzeit beim Quiz-Zeitlimit */
const QUIZ_GRACE_MS = 1500;

export interface Participant {
  id: number;
  runId: number;
  name: string | null;
  /** Schon einmal per WebSocket verbunden (`connected_at`) */
  connected: boolean;
}

export async function participantByToken(db: Db, token: string | undefined): Promise<Participant | null> {
  if (!token || token.length !== 32) return null;
  const row = await one<{ id: number; run_id: number; name: string | null; connected: number }>(
    db,
    `SELECT p.id, p.run_id, p.name, p.connected_at IS NOT NULL AS connected
       FROM participants p JOIN runs r ON r.id = p.run_id WHERE p.token = ? AND r.ended_at IS NULL`,
    [token],
  );
  return row ? { id: row.id, runId: row.run_id, name: row.name, connected: !!Number(row.connected) } : null;
}

/** Erste Verbindung eines Eintrags merken – erst ab dann zählt er gegen MAX_PARTICIPANTS_PER_RUN */
export async function markConnected(db: Db, p: Participant) {
  if (!p.connected) await exec(db, 'UPDATE participants SET connected_at = UTC_TIMESTAMP(3) WHERE id = ? AND connected_at IS NULL', [p.id]);
}

export function participantRoutes(app: FastifyInstance, db: Db, live: LiveHub, netKey: Buffer) {
  const netOf = (request: FastifyRequest, runId: number) => networkHash(netKey, runId, request.ip);

  async function auth(request: FastifyRequest, reply: FastifyReply): Promise<Participant | null> {
    const header = request.headers[PARTICIPANT_HEADER];
    const p = await participantByToken(db, typeof header === 'string' ? header : undefined);
    if (!p) {
      void reply.code(401).send({ error: 'Bitte erneut beitreten, die Sitzung ist abgelaufen' });
      return null;
    }
    return p;
  }

  async function currentSlide(runId: number, slideId: number) {
    const run = await one<{ state: string; presentation_id: number }>(db, 'SELECT state, presentation_id FROM runs WHERE id = ?', [runId]);
    if (!run) return null;
    const state = json<RunState>(run.state);
    const slides = await loadSlides(db, run.presentation_id);
    const slide = slides.find((s) => s.id === slideId);
    // Parkplatz und Q&A mit „jederzeit“ nehmen auch Beiträge an, wenn sie nicht gezeigt werden.
    const anytime = !!slide && isAnytimeSlide(slide);
    if (state.slideId !== slideId && !anytime) return { error: 'Diese Folie ist nicht mehr aktiv' } as const;
    if (state.locked.includes(slideId)) return { error: 'Antworten sind gerade geschlossen' } as const;
    if (!slide) return { error: 'Folie nicht gefunden' } as const;
    return { state, slide, slides } as const;
  }

  // Viele Teilnehmende sitzen hinter derselben Firmen-IP: Limits pro Token, nicht pro IP.
  const perParticipant = (max: number) => ({
    config: {
      rateLimit: {
        max,
        timeWindow: '1 minute',
        keyGenerator: (req: FastifyRequest) => String(req.headers[PARTICIPANT_HEADER] ?? req.ip),
      },
    },
  });

  // Beitritt ist der Moment, in dem alle gleichzeitig kommen – oft über dieselbe Firmen-IP.
  app.post(
    '/api/join',
    { config: { rateLimit: { max: 2000, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => addressKey(req.ip) } } },
    async (request, reply) => {
      const body = z.object({ code: z.string().trim(), token: z.string().optional() }).parse(request.body);
      const code = body.code.replace(/\D/g, '');
      // Wiederkommen mit gültigem Token ist kein Raten: läuft an allen Sperren vorbei.
      const existing = await participantByToken(db, body.token);
      if (existing) {
        const own = await one<{ id: number }>(db, 'SELECT id FROM runs WHERE id = ? AND code = ?', [existing.runId, code]);
        if (own) {
          // Immer das zuletzt genutzte Netz – maßgeblich fürs Übernehmen per Name
          await exec(db, 'UPDATE participants SET net_hash = ? WHERE id = ?', [netOf(request, existing.runId), existing.id]);
          return { runId: existing.runId, token: body.token, name: existing.name };
        }
      }
      const address = addressKey(request.ip);
      if (joinBlocked(address))
        return reply.code(429).send({ error: 'Zu viele falsche Codes, bitte in ein paar Minuten erneut versuchen' });
      if (failedJoinsGlobal.count(Date.now()) >= MAX_FAILED_JOINS_PER_MINUTE)
        return reply
          .code(429)
          .header('Retry-After', String(JOIN_PAUSE_SECONDS))
          .send({ error: 'Gerade versuchen sehr viele beizutreten, bitte einen Moment warten', retryAfter: JOIN_PAUSE_SECONDS });
      const run = await one<{ id: number }>(db, 'SELECT id FROM runs WHERE code = ? AND ended_at IS NULL', [code]);
      if (!run) {
        recordFailedJoin(address);
        failedJoinsGlobal.add(Date.now());
        return reply.code(404).send({ error: 'Diesen Code gibt es nicht (mehr)' });
      }

      // Neue Einträge je Netz begrenzen – geprüft und gezählt ohne `await` dazwischen
      const wait = newEntries.take(`${run.id}:${address}`, Date.now());
      if (wait > 0) {
        const seconds = Math.min(30, Math.ceil(wait / 1000));
        return reply
          .code(429)
          .header('Retry-After', String(seconds))
          .send({ error: 'Gerade treten sehr viele aus diesem Netz bei, bitte einen Moment warten', retryAfter: seconds });
      }
      const counts = async () => {
        const row = await one<{ n: number; counted: number | string | null }>(
          db,
          'SELECT COUNT(*) AS n, SUM(name IS NOT NULL OR connected_at IS NOT NULL) AS counted FROM participants WHERE run_id = ?',
          [run.id],
        );
        return { total: Number(row?.n ?? 0), counted: Number(row?.counted ?? 0) };
      };
      let n = await counts();
      if (n.total >= MAX_PARTICIPANTS_PER_RUN && n.counted < MAX_PARTICIPANTS_PER_RUN) {
        const now = Date.now();
        if (now - (lastPrune.get(run.id) ?? 0) >= PRUNE_EVERY_MS || n.total >= MAX_ENTRIES_PER_RUN) {
          lastPrune.delete(run.id);
          lastPrune.set(run.id, now);
          // Nur zuletzt benutzte Durchführungen merken
          if (lastPrune.size > 1000) lastPrune.delete(lastPrune.keys().next().value!);
          // Erst nur nie verbundene älter als 10 Minuten; an der harten Grenze schon ab 1 Minute
          const minutes = n.total >= MAX_ENTRIES_PER_RUN ? 1 : 10;
          if ((await pruneStaleEntries(db, run.id, [...live.connectedIds(run.id)], minutes)) > 0) n = await counts();
        }
      }
      if (n.counted >= MAX_PARTICIPANTS_PER_RUN || n.total >= MAX_ENTRIES_PER_RUN) {
        return reply.code(503).send({ error: 'Diese Präsentation ist voll' });
      }
      const token = randomBytes(24).toString('base64url');
      await exec(db, 'INSERT INTO participants (run_id, token, net_hash) VALUES (?, ?, ?)', [run.id, token, netOf(request, run.id)]);
      return { runId: run.id, token, name: null };
    },
  );

  pauseRoutes(app, db, live, { auth, rateLimit: perParticipant(30) });

  /**
   * Name setzen. Wer aus Versehen ein neues Token bekommen hat (anderer Browser, Daten
   * gelöscht) und denselben Namen eingibt, wird gefragt, ob er schon dabei war (409 mit
   * `nameTaken`) – aber nur, wenn sich der alte Eintrag übernehmen lässt: Dort ist kein Gerät
   * verbunden, und die Anfrage kommt aus demselben Netz, das der Eintrag zuletzt genutzt hat
   * (`net_hash`; sonst könnte jeder per Name fremde Einträge kapern). Von der Moderation angelegte
   * Personen (`host_added`, ohne Gerät) sind frei, bis jemand sie übernimmt – dann gilt dessen Netz.
   * Mit `as: 'existing'` übernimmt das Gerät den alten Eintrag samt Stimmen, Karten, Gruppe und
   * Quizpunkten; der frische Eintrag wird gelöscht. Sonst (und mit `as: 'new'`) ist es eine neue
   * Person: Gibt es den Namen schon, bekommt sie automatisch „Anna 2“, „Anna 3“ … (`uniqueName`).
   * Gefragt wird nur beim ersten Namen eines Eintrags, nie beim Umbenennen.
   */
  app.post('/api/p/name', perParticipant(20), async (request, reply) => {
    const p = await auth(request, reply);
    if (!p) return;
    const parsed = z.object({ name: participantName, as: z.enum(['new', 'existing']).optional() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Ungültiger Name' });
    const { name, as } = parsed.data;
    return withRunLock(p.runId, async () => {
      let id = p.id;
      let token: string | undefined;
      let saved = name;
      const net = netOf(request, p.runId);
      if (!p.name) {
        const named = await query<{ id: number; name: string; token: string; net_hash: Buffer | null; host_added: number; fake: number }>(
          db,
          'SELECT id, name, token, net_hash, host_added, fake FROM participants WHERE run_id = ? AND id <> ? AND name IS NOT NULL ORDER BY id',
          [p.runId, p.id],
        );
        const others = named.filter((o) => !o.fake && sameName(o.name, name));
        const offline = others.filter((o) => !live.connected(p.runId, o.id));
        const sameNet = (o: (typeof others)[number]) => (o.net_hash ? Buffer.from(o.net_hash).equals(net) : o.host_added === 1);
        // Nur ein getrennter Eintrag aus demselben Netz lässt sich übernehmen – dann wird gefragt
        const free = offline.find(sameNet);
        if (as === 'existing') {
          if (!free) {
            return reply.code(409).send({
              error: others.length ? 'Das geht leider nicht, bitte neu mitmachen' : 'Diesen Namen gibt es hier noch nicht',
            });
          }
          await exec(db, 'DELETE FROM participants WHERE id = ?', [p.id]);
          live.forget(p.runId, p.id);
          id = free.id;
          token = free.token;
          saved = free.name;
        } else if (free && as !== 'new') {
          return reply.code(409).send({ error: `„${free.name}“ ist schon dabei`, nameTaken: { name: free.name } });
        } else {
          // Neue Person: Gibt es den Namen schon, automatisch „Anna 2“, „Anna 3“ … (auch gegen Testteilnehmende)
          saved = uniqueName(
            name,
            named.map((o) => o.name),
          );
        }
      }
      if (id === p.id) await exec(db, 'UPDATE participants SET name = ?, net_hash = ? WHERE id = ?', [saved, net, p.id]);
      else await exec(db, 'UPDATE participants SET net_hash = ? WHERE id = ?', [net, id]);
      const run = await loadRunState(db, p.runId);
      if (run && !run.ended) {
        const next = await placeLatecomer(db, p.runId, run.state, await loadSlides(db, run.presentationId), id);
        if (next) await saveRunState(db, p.runId, next);
      }
      live.notify(p.runId);
      return { name: saved, ...(token && { token }) };
    });
  });

  app.post('/api/p/respond', perParticipant(60), async (request, reply) => {
    const p = await auth(request, reply);
    if (!p) return;
    const body = z.object({ slideId: z.number().int(), payload: z.unknown() }).parse(request.body);
    const ctx = await currentSlide(p.runId, body.slideId);
    if (!ctx) return reply.code(404).send({ error: 'Nicht gefunden' });
    if ('error' in ctx) return reply.code(409).send({ error: ctx.error });
    const { slide, state } = ctx;
    if (!isResponseType(slide.type)) return reply.code(400).send({ error: 'Auf diese Folie kann man nicht so antworten' });

    const result = validateResponse(slide.type, slide.config as never, body.payload);
    if (!result.ok) return reply.code(400).send({ error: result.error });
    let payload: unknown = result.value;
    let round = 1;

    if (slide.type === 'quiz') {
      const q = effectiveQuiz(state, slide.id, Date.now() - QUIZ_GRACE_MS);
      if (q.phase === 'ready') return reply.code(409).send({ error: 'Die Frage ist noch nicht gestartet' });
      if (q.phase !== 'open') return reply.code(409).send({ error: 'Die Zeit ist abgelaufen' });
      const choice = (result.value as { choice: number }).choice;
      const correct = slide.config.correct.includes(choice);
      const ms = Math.max(0, Date.now() - (q.openedAt ?? Date.now()));
      if (!p.name) return reply.code(409).send({ error: 'Bitte zuerst einen Namen eingeben' });
      payload = { choice, correct, ms, points: quizPoints(correct, ms, slide.config.timeLimit) } satisfies QuizAnswer;
    }
    if (slide.type === 'board') {
      // Nur Einträge, die auf dieser Folie zur Wahl stehen
      const allowed = new Set(targetsOf(slide.config, await loadBoard(db, p.runId, ctx.slides, slide)));
      const value = result.value as ResponsePayloads['board'];
      const keys = Object.keys(value.dots ?? value.ratings ?? value.picks ?? {});
      if (keys.some((k) => !allowed.has(k))) return reply.code(409).send({ error: 'Die Auswahl hat sich geändert, bitte noch einmal' });
    }
    if (slide.type === 'sentence') {
      const s = sentenceState(state, slide.id);
      if (s.done) return reply.code(409).send({ error: 'Der Satz ist fertig' });
      if (s.revealed) return reply.code(409).send({ error: 'Die Runde ist geschlossen, gleich geht es weiter' });
      round = s.round;
    }

    const final = (FINAL_RESPONSE_TYPES as readonly string[]).includes(slide.type);
    try {
      await exec(
        db,
        `INSERT INTO responses (run_id, slide_id, participant_id, round, payload) VALUES (?, ?, ?, ?, ?)` +
          (final ? '' : ' ON DUPLICATE KEY UPDATE payload = VALUES(payload)'),
        [p.runId, slide.id, p.id, round, JSON.stringify(payload)],
      );
    } catch (err) {
      if (isDuplicateKey(err)) return reply.code(409).send({ error: 'Du hast schon geantwortet' });
      throw err;
    }
    live.notify(p.runId);
    return { ok: true };
  });

  app.post('/api/p/posts', perParticipant(30), async (request, reply) => {
    const p = await auth(request, reply);
    if (!p) return;
    const body = z.object({ slideId: z.number().int() }).and(postInput).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Ungültige Eingabe' });
    const ctx = await currentSlide(p.runId, body.data.slideId);
    if (!ctx) return reply.code(404).send({ error: 'Nicht gefunden' });
    if ('error' in ctx) return reply.code(409).send({ error: ctx.error });
    const { slide } = ctx;
    if (!isPostType(slide.type)) return reply.code(400).send({ error: 'Auf dieser Folie gibt es keine Beiträge' });

    if (slide.type === 'open' && body.data.text.length > slide.config.maxLength) {
      return reply.code(400).send({ error: `Höchstens ${slide.config.maxLength} Zeichen` });
    }
    let column: number | null = null;
    let team: number | null = null;
    if (slide.type === 'board') {
      // Gruppenweises Sammeln: Karte gehört zur Arbeitsgruppe der Person
      team = teamForNewCard(ctx.slides, slide, ctx.state, p.id);
      if (slide.config.mode !== 'collect') return reply.code(400).send({ error: 'Auf dieser Folie werden keine Karten gesammelt' });
      if (body.data.text.length > 300) return reply.code(400).send({ error: 'Höchstens 300 Zeichen' });
      // Beim Parkplatz zählen die Karten aller Sammel-Folien der Wand zusammen
      const own = await one<{ n: number }>(
        db,
        'SELECT COUNT(*) AS n FROM posts WHERE run_id = ? AND slide_id IN (?) AND participant_id = ?',
        [p.runId, collectSlideIds(ctx.slides, slide), p.id],
      );
      if (Number(own?.n ?? 0) >= slide.config.maxCards) {
        return reply.code(429).send({ error: `Höchstens ${slide.config.maxCards} ${slide.config.maxCards === 1 ? 'Karte' : 'Karten'}` });
      }
      if (slide.config.tags.length > 0) {
        column = body.data.column ?? null;
        if (column !== null && column >= slide.config.tags.length) return reply.code(400).send({ error: 'Unbekannte Kennzeichnung' });
      }
    }
    if (slide.type === 'pinboard') {
      // Mehrere Bereiche: Die Person muss einen wählen (sonst landete alles stillschweigend im ersten)
      if (body.data.column === undefined && slide.config.columns.length > 1)
        return reply.code(400).send({ error: 'Bitte zuerst einen Bereich wählen' });
      column = body.data.column ?? 0;
      if (column >= slide.config.columns.length) return reply.code(400).send({ error: 'Unbekannte Spalte' });
    }
    if (slide.type === 'qa' && !p.name) return reply.code(409).send({ error: 'Bitte zuerst deinen Namen eingeben' });

    // Fragen zählen über alle Q&A-Folien der Durchführung
    const countIds = slide.type === 'qa' ? qaSlideIds(ctx.slides) : [slide.id];
    const count = await one<{ n: number }>(
      db,
      'SELECT COUNT(*) AS n FROM posts WHERE run_id = ? AND slide_id IN (?) AND participant_id = ?',
      [p.runId, countIds, p.id],
    );
    if ((count?.n ?? 0) >= MAX_POSTS_PER_SLIDE) return reply.code(429).send({ error: 'Du hast hier schon sehr viel beigetragen' });

    const status = slide.type === 'qa' && slide.config.moderated ? 'pending' : 'visible';
    await exec(
      db,
      'INSERT INTO posts (run_id, slide_id, participant_id, author_name, text, column_index, team, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [p.runId, slide.id, p.id, slide.type === 'qa' ? p.name : null, body.data.text, column, team, status],
    );
    live.notify(p.runId);
    return { ok: true, status };
  });

  /** Eigene Karte einer Kartenwand ändern oder löschen – solange gesammelt wird. */
  async function ownCard(request: FastifyRequest, reply: FastifyReply) {
    const p = await auth(request, reply);
    if (!p) return null;
    const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
    const post = await one<{ slide_id: number }>(db, 'SELECT slide_id FROM posts WHERE id = ? AND run_id = ? AND participant_id = ?', [
      id,
      p.runId,
      p.id,
    ]);
    if (!post) return (void reply.code(404).send({ error: 'Karte nicht gefunden' }), null);
    const ctx = await currentSlide(p.runId, post.slide_id);
    if (!ctx) return (void reply.code(404).send({ error: 'Nicht gefunden' }), null);
    if ('error' in ctx) return (void reply.code(409).send({ error: ctx.error }), null);
    if (ctx.slide.type !== 'board' || ctx.slide.config.mode !== 'collect') {
      return (void reply.code(400).send({ error: 'Diese Karte lässt sich hier nicht ändern' }), null);
    }
    return { p, id, slide: ctx.slide };
  }

  app.patch('/api/p/posts/:id', perParticipant(60), async (request, reply) => {
    const ctx = await ownCard(request, reply);
    if (!ctx) return;
    const body = cardEditInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Ungültige Eingabe' });
    const column = body.data.column ?? null;
    if (column !== null && column >= ctx.slide.config.tags.length) return reply.code(400).send({ error: 'Unbekannte Kennzeichnung' });
    await exec(db, 'UPDATE posts SET text = ?, column_index = ? WHERE id = ?', [body.data.text, column, ctx.id]);
    live.notify(ctx.p.runId);
    return { ok: true };
  });

  app.delete('/api/p/posts/:id', perParticipant(60), async (request, reply) => {
    const ctx = await ownCard(request, reply);
    if (!ctx) return;
    await exec(db, 'DELETE FROM posts WHERE id = ?', [ctx.id]);
    live.notify(ctx.p.runId);
    return { ok: true };
  });

  /**
   * Teilnehmende arbeiten an der Wand mit – nur wenn freigegeben: „own“ erlaubt,
   * die eigenen Karten einzuordnen, „all“ das gemeinsame Bearbeiten der ganzen Wand.
   */
  app.post('/api/p/board', perParticipant(120), async (request, reply) => {
    const p = await auth(request, reply);
    if (!p) return;
    const body = z.object({ slideId: z.number().int(), op: boardOp }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Ungültige Eingabe' });
    const { op } = body.data;
    const ctx = await currentSlide(p.runId, body.data.slideId);
    if (!ctx) return reply.code(404).send({ error: 'Nicht gefunden' });
    if ('error' in ctx) return reply.code(409).send({ error: ctx.error });
    const { slide, state } = ctx;
    if (slide.type !== 'board' || (slide.config.mode !== 'cluster' && slide.config.mode !== 'place')) {
      return reply.code(400).send({ error: 'Hier kann nichts verschoben werden' });
    }
    const rights = boardRights(state, slide);
    if (rights === 'host') return reply.code(403).send({ error: 'Die Moderation ordnet die Karten' });
    if (!(PARTICIPANT_BOARD_OPS as readonly string[]).includes(op.op))
      return reply.code(403).send({ error: 'Das darf nur die Moderation' });

    if (rights === 'own') {
      const isOwn = async (postId: number) =>
        !!(await one(db, 'SELECT id FROM posts WHERE id = ? AND run_id = ? AND participant_id = ?', [postId, p.runId, p.id]));
      const ownGroup = async (groupId: number) =>
        !!(await one(db, 'SELECT id FROM board_groups WHERE id = ? AND run_id = ? AND participant_id = ?', [groupId, p.runId, p.id]));
      const allowed =
        (op.op === 'assign' && (await isOwn(op.postId))) ||
        (op.op === 'card-edit' && (await isOwn(op.postId))) ||
        (op.op === 'group-rename' && (await ownGroup(op.groupId))) ||
        (op.op === 'place' && op.key.startsWith('c') && (await isOwn(Number(op.key.slice(1))))) ||
        (op.op === 'group-add' && op.postIds.length > 0 && (await Promise.all(op.postIds.map(isOwn))).every(Boolean));
      if (!allowed) return reply.code(403).send({ error: 'Du kannst nur deine eigenen Karten und Gruppen bearbeiten' });
    }
    try {
      await withRunLock(p.runId, async () => {
        const { board } = slide.config;
        if (op.op === 'group-add') {
          const own = await one<{ n: number }>(
            db,
            'SELECT COUNT(*) AS n FROM board_groups WHERE run_id = ? AND board = ? AND participant_id = ?',
            [p.runId, board, p.id],
          );
          if (Number(own?.n ?? 0) >= MAX_GROUPS_PER_BOARD) throw new CommandError('Höchstens 20 eigene Gruppen auf dieser Wand');
          const all = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM board_groups WHERE run_id = ? AND board = ?', [
            p.runId,
            board,
          ]);
          if (Number(all?.n ?? 0) >= MAX_BOARD_GROUPS) throw new CommandError('Auf dieser Wand gibt es schon sehr viele Gruppen');
        }
        if (op.op === 'card-add') {
          const cards = await one<{ n: number }>(
            db,
            'SELECT COUNT(*) AS n FROM posts WHERE run_id = ? AND slide_id = ? AND participant_id = ?',
            [p.runId, slide.id, p.id],
          );
          if (Number(cards?.n ?? 0) >= MAX_POSTS_PER_SLIDE) throw new CommandError('Du hast hier schon sehr viel beigetragen');
        }
        await (op.op === 'card-add' || op.op === 'group-add'
          ? applyBoardOp(db, p.runId, ctx.slides, slide, op, p.id)
          : applyBoardOp(db, p.runId, ctx.slides, slide, op));
      });
    } catch (err) {
      if (err instanceof CommandError) return reply.code(409).send({ error: err.message });
      throw err;
    }
    live.notify(p.runId);
    return { ok: true };
  });

  app.post('/api/p/posts/:id/vote', perParticipant(120), async (request, reply) => {
    const p = await auth(request, reply);
    if (!p) return;
    const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
    const post = await one<{ slide_id: number; status: string }>(db, 'SELECT slide_id, status FROM posts WHERE id = ? AND run_id = ?', [
      id,
      p.runId,
    ]);
    if (!post || post.status !== 'visible') return reply.code(404).send({ error: 'Beitrag nicht gefunden' });
    let ctx = await currentSlide(p.runId, post.slide_id);
    // Fragen gelten für die ganze Durchführung: abstimmen auf jeder gerade gezeigten Q&A-Folie
    if (ctx && 'error' in ctx) {
      const run = await one<{ state: string }>(db, 'SELECT state FROM runs WHERE id = ?', [p.runId]);
      const shown = run ? json<RunState>(run.state).slideId : null;
      if (shown !== null && shown !== post.slide_id) {
        const here = await currentSlide(p.runId, shown);
        if (here && !('error' in here) && here.slide.type === 'qa' && here.slides.find((s) => s.id === post.slide_id)?.type === 'qa')
          ctx = here;
      }
    }
    if (!ctx) return reply.code(404).send({ error: 'Nicht gefunden' });
    if ('error' in ctx) return reply.code(409).send({ error: ctx.error });
    const votable = ctx.slide.type === 'qa' || (ctx.slide.type === 'brainstorm' && ctx.slide.config.allowVotes);
    if (!votable) return reply.code(400).send({ error: 'Hier kann nicht abgestimmt werden' });

    const voted = await transaction(db, async (conn) => {
      const removed = await exec(conn, 'DELETE FROM post_votes WHERE post_id = ? AND participant_id = ?', [id, p.id]);
      if (removed.affectedRows > 0) {
        await exec(conn, 'UPDATE posts SET votes = GREATEST(votes, 1) - 1 WHERE id = ?', [id]);
        return false;
      }
      await exec(conn, 'INSERT INTO post_votes (post_id, participant_id) VALUES (?, ?)', [id, p.id]);
      await exec(conn, 'UPDATE posts SET votes = votes + 1 WHERE id = ?', [id]);
      return true;
    });
    live.notify(p.runId);
    return { voted };
  });
}
