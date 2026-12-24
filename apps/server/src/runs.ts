import { randomBytes, randomInt } from 'node:crypto';
import { startSimulation } from './rehearsal.ts';
import {
  boardRights,
  groupKey,
  finalLevels,
  levelsText,
  parseBoardKey,
  tagCountText,
  type BoardSummary,
  type HandoutBoardEntry,
  assetUrl,
  contentDisposition,
  buildSteps,
  slideStep,
  teamsCommand,
  PODIUM_STEPS,
  hostCommand,
  initialRunState,
  isPostType,
  qaSlideIds,
  quizState,
  sentenceStart,
  sentenceState,
  slideHeadline,
  SLIDE_TYPE_LABELS,
  hasDownloads,
  type HandoutData,
  type HandoutSlide,
  type HostCommand,
  type PublicSlide,
  type EndedLinks,
  type Slide,
  type SlideConfigs,
  type SlideResults,
  type RunState,
  extendCountdown,
  skipPhase,
  scheduleCountdown,
  type SlideSchedule,
  edgeSlide,
  isLate,
  releaseOnShow,
  navigate,
  navStamp,
  resumeDecision,
  countdownStatus,
  assignmentAt,
  taskSummary,
} from '@slides/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAccess } from './access.ts';
import { touchOf } from './editing.ts';
import { snapshotVersion } from './versions.ts';
import { applyTeamsCommand, isTeamsCommand, placeLatecomersOnEnter, teamName } from './teams.ts';
import { applyPauseCommand, endPause, startSlidePause } from './pause.ts';
import { applyModerationCommand, isModerationCommand } from './moderation.ts';
import { applyTurnsCommand, isTurnsCommand, roundStep } from './turns.ts';
import { applyBreakoutCommand } from './breakout.ts';
import { applyTaskHelpCommand } from './tasks.ts';
import { BRAND_COLUMNS, brandView, type BrandRow } from './brands.ts';
import { applyBoardOp, boardSummary, clearBoardSlide } from './board.ts';
import { exec, isDuplicateKey, json, one, query, transaction, type Db } from './db.ts';
import { CommandError } from './errors.ts';
import { exportCsv } from './export.ts';
import { loadRunNotes } from './notes.ts';
import type { LiveHub } from './live.ts';
import { computeResults, effectiveQuiz, loadSlides, sentenceText } from './snapshot.ts';
import { loadSchedule } from './schedule.ts';
import { loadSkipped } from './skipped.ts';
import { removeUnknown, stateParticipantIds } from './unknown.ts';

/** Befehle pro Durchführung nacheinander ausführen (ein Prozess, kein DB-Lock nötig). */
const locks = new Map<number | string, Promise<unknown>>();
export function withRunLock<T>(runId: number | string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(runId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.catch(() => undefined);
  locks.set(runId, settled);
  void settled.then(() => {
    if (locks.get(runId) === settled) locks.delete(runId);
  });
  return next;
}

export { CommandError };

export async function loadRunState(db: Db, runId: number): Promise<{ state: RunState; presentationId: number; ended: boolean } | null> {
  const row = await one<{ state: string; presentation_id: number; ended_at: Date | null }>(
    db,
    'SELECT state, presentation_id, ended_at FROM runs WHERE id = ?',
    [runId],
  );
  return row ? { state: json<RunState>(row.state), presentationId: row.presentation_id, ended: row.ended_at !== null } : null;
}

export async function saveRunState(db: Db, runId: number, state: RunState) {
  await exec(db, 'UPDATE runs SET state = ? WHERE id = ?', [JSON.stringify(state), runId]);
}

const startsHidden = (slide: Slide | undefined) => !!slide && (slide.config as { startHidden?: unknown }).startHidden === true;

/**
 * Folie mit „erst aufdecken“ betreten: Ergebnisse auf dem Beamer verbergen.
 * Beim Verlassen einer solchen Folie werden sie wieder gezeigt – sonst bleibt
 * die Einstellung wie bisher folienübergreifend stehen.
 */
export function applyStartHidden(state: RunState, slides: Slide[], previousSlideId: number | null) {
  if (state.slideId === previousSlideId) return;
  if (startsHidden(slides.find((s) => s.id === state.slideId))) state.resultsVisible = false;
  else if (startsHidden(slides.find((s) => s.id === previousSlideId))) state.resultsVisible = true;
}

/**
 * Wendet einen Steuerbefehl auf den Zustand an. `buildSteps` kennt je Folie die
 * Anzahl der Aufbau-Klicks (importierte Animationen), `schedule` den Ablaufplan
 * je Folie (Auto-Start des Countdowns beim Betreten, Countdown der Folie).
 */
/**
 * Aufdeck-Schritte je Folie. Quiz-Finale: so viele, wie das Treppchen Stufen hat (verschiedene
 * Punktzahlen, höchstens drei) – sonst gäbe es bei wenigen Mitspielenden Klicks ohne Wirkung.
 */
async function stepsWithPodium(db: Db, runId: number, slides: readonly Slide[]): Promise<Map<number, number>> {
  const steps = new Map(slides.map((s) => [s.id, buildSteps(s)]));
  const podiums = slides.filter((s) => s.type === 'podium' && buildSteps(s) > 0);
  if (podiums.length === 0) return steps;
  const [row] = await query<{ places: number }>(
    db,
    `SELECT COUNT(DISTINCT total) AS places FROM (
       SELECT SUM(JSON_VALUE(r.payload, '$.points')) AS total FROM responses r JOIN slides s ON s.id = r.slide_id
        WHERE r.run_id = ? AND s.type = 'quiz' GROUP BY r.participant_id) t`,
    [runId],
  );
  for (const p of podiums) steps.set(p.id, Math.min(PODIUM_STEPS, Number(row?.places ?? 0)));
  return steps;
}

/**
 * Links, die Teilnehmende nach dem Ende sehen: Folien-Freigabe und – nur ohne Namen und
 * solange gültig – das geteilte Fotoprotokoll. Auch beim späteren Wiederverbinden (`app.ts`).
 */
export async function endedLinks(db: Db, runId: number): Promise<EndedLinks> {
  const run = await one<{
    handout_token: string | null;
    protocol_token: string | null;
    protocol_names: number;
    protocol_expires: Date | null;
  }>(
    db,
    `SELECT r.handout_token, r.protocol_token, r.protocol_names, r.protocol_expires
       FROM runs r JOIN presentations p ON p.id = r.presentation_id
      WHERE r.id = ? AND p.deleted_at IS NULL`,
    [runId],
  );
  if (!run) return { handoutUrl: null, protocolUrl: null };
  const protocolOpen =
    run.protocol_token && !run.protocol_names && (run.protocol_expires === null || run.protocol_expires.getTime() > Date.now());
  return {
    handoutUrl: run.handout_token ? `/h/${run.handout_token}` : null,
    protocolUrl: protocolOpen ? `/p/${run.protocol_token}` : null,
  };
}

export function applyCommand(
  state: RunState,
  cmd: HostCommand,
  slideIds: number[],
  now = Date.now(),
  buildSteps: Map<number, number> = new Map(),
  schedule: Map<number, SlideSchedule> = new Map(),
  /** Ausgeblendete Folien: Blättern und Pos1/Ende überspringen sie, `goto` und Nummer + Enter nicht */
  skipped: ReadonlySet<number> = new Set(),
): RunState {
  const s: RunState = structuredClone(state);
  const setBuild = (slideId: number, value: number) => {
    s.build = { ...s.build, [slideId]: value };
  };
  const enter = (slideId: number, build: number) => {
    if (s.slideId !== slideId) {
      s.slideId = slideId;
      s.spotlight = null;
      s.leaderboard = false;
      if (s.picker?.shown) s.picker = { ...s.picker, shown: false };
      // Reihum: Folienwechsel blendet die Liste aus; wer dran ist, bleibt (kurz zurückblättern verliert nichts)
      if (s.turns?.shown) s.turns = { ...s.turns, shown: false };
      // Abgelaufener Countdown: mit dem Folienwechsel weg, wie „Timer aus“ – ein laufender läuft weiter
      if (s.countdown && countdownStatus(s.countdown, now).done) s.countdown = null;
      // Countdown beim Betreten neu starten
      const plan = schedule.get(slideId);
      if (plan?.autoCountdown && !s.autoCountdownOff) {
        const countdown = scheduleCountdown(plan, now, slideId);
        if (countdown) s.countdown = countdown;
      }
    }
    setBuild(slideId, build);
  };
  const assertSlide = (id: number) => {
    if (!slideIds.includes(id)) throw new CommandError('Folie gehört nicht zu dieser Präsentation');
  };
  switch (cmd.action) {
    case 'goto':
      assertSlide(cmd.slideId);
    // fällt durch: Ziel wie beim Offline-Modus im Steuerpult (`navigate` in shared)
    case 'step':
    case 'jump': {
      const at = { slideId: s.slideId, build: s.slideId === null ? 0 : (s.build?.[s.slideId] ?? 0) };
      const target = navigate(at, cmd, { ids: slideIds, steps: buildSteps, skipped });
      if (target && target.slideId !== null) enter(target.slideId, target.build);
      s.blank = null;
      endPause(s);
      break;
    }
    case 'resume': {
      // Nach einem Netzausfall: dieselben Folgen wie Blättern (Countdown, Pause …), nur wenn wirklich geblättert wurde
      assertSlide(cmd.slideId);
      const at = { slideId: s.slideId, build: s.slideId === null ? 0 : (s.build?.[s.slideId] ?? 0) };
      if (resumeDecision(at, cmd.seen) === 'keep') break;
      if (cmd.seen.length > 1) {
        enter(cmd.slideId, Math.min(cmd.build, buildSteps.get(cmd.slideId) ?? 0));
        endPause(s);
      }
      s.blank = cmd.blank;
      break;
    }
    case 'blank':
      s.blank = cmd.mode;
      break;
    case 'results':
      s.resultsVisible = cmd.visible;
      break;
    case 'lock':
      assertSlide(cmd.slideId);
      s.locked = cmd.locked ? [...new Set([...s.locked, cmd.slideId])] : s.locked.filter((id) => id !== cmd.slideId);
      break;
    case 'spotlight':
      s.spotlight = cmd.postId;
      break;
    case 'join':
      s.showJoin = cmd.visible;
      break;
    case 'rejoin-hint':
      s.rejoinHint = cmd.enabled;
      break;
    case 'anonymous':
      s.anonymous = cmd.enabled;
      break;
    case 'downloads': {
      assertSlide(cmd.slideId);
      const others = (s.downloads ?? []).filter((id) => id !== cmd.slideId);
      s.downloads = cmd.released ? [...others, cmd.slideId] : others;
      break;
    }
    case 'leaderboard':
      s.leaderboard = cmd.visible;
      break;
    case 'quiz-start': {
      assertSlide(cmd.slideId);
      const q = quizState(s, cmd.slideId);
      if (q.phase !== 'ready') throw new CommandError('Diese Frage läuft bereits');
      s.quiz[cmd.slideId] = { ...q, phase: 'open', openedAt: now, closesAt: null };
      break;
    }
    case 'quiz-close': {
      assertSlide(cmd.slideId);
      const q = quizState(s, cmd.slideId);
      s.quiz[cmd.slideId] = { ...q, phase: 'closed', closesAt: Math.min(q.closesAt ?? now, now) };
      break;
    }
    case 'quiz-reveal': {
      assertSlide(cmd.slideId);
      const q = quizState(s, cmd.slideId);
      s.quiz[cmd.slideId] = { ...q, phase: 'closed', closesAt: Math.min(q.closesAt ?? now, now), revealed: true };
      s.resultsVisible = true;
      break;
    }
    case 'quiz-reset':
      assertSlide(cmd.slideId);
      delete s.quiz[cmd.slideId];
      break;
    case 'sentence-reveal': {
      assertSlide(cmd.slideId);
      s.sentence[cmd.slideId] = { ...sentenceState(s, cmd.slideId), revealed: cmd.revealed };
      break;
    }
    case 'sentence-append': {
      assertSlide(cmd.slideId);
      const st = sentenceState(s, cmd.slideId);
      s.sentence[cmd.slideId] = { ...st, words: [...st.words, cmd.word], round: st.round + 1, revealed: false };
      break;
    }
    case 'sentence-undo': {
      assertSlide(cmd.slideId);
      const st = sentenceState(s, cmd.slideId);
      if (st.words.length === 0) throw new CommandError('Es wurde noch kein Wort angehängt');
      s.sentence[cmd.slideId] = { ...st, words: st.words.slice(0, -1), round: st.round + 1, revealed: false, done: false };
      break;
    }
    case 'sentence-done': {
      assertSlide(cmd.slideId);
      s.sentence[cmd.slideId] = { ...sentenceState(s, cmd.slideId), done: cmd.done, revealed: false };
      break;
    }
    case 'sentence-reset': {
      assertSlide(cmd.slideId);
      const st = sentenceState(s, cmd.slideId);
      s.sentence[cmd.slideId] = { ...st, words: [], round: st.round + 1, revealed: false, done: false };
      break;
    }
    case 'timer-reset':
      s.timerStartedAt = now;
      break;
    case 'countdown':
      s.countdown = cmd.seconds === null ? null : { endsAt: now + cmd.seconds * 1000, seconds: cmd.seconds };
      break;
    case 'team-done':
      assertSlide(cmd.slideId);
      applyBreakoutCommand(s, cmd, now);
      break;
    case 'callback':
      applyBreakoutCommand(s, cmd, now);
      break;
    case 'task-help-clear':
      assertSlide(cmd.slideId);
      applyTaskHelpCommand(s, cmd, now);
      break;
    case 'announce':
      s.announcement = cmd.text ? { text: cmd.text, at: now } : null;
      break;
    case 'countdown-slide': {
      assertSlide(cmd.slideId);
      const countdown = scheduleCountdown(schedule.get(cmd.slideId), now, cmd.slideId);
      if (!countdown) throw new CommandError('Diese Folie hat weder Phasen noch eine geplante Dauer');
      s.countdown = countdown;
      break;
    }
    case 'countdown-skip':
      if (!s.countdown) throw new CommandError('Es läuft kein Countdown');
      s.countdown = skipPhase(s.countdown, now);
      break;
    case 'countdown-auto':
      s.autoCountdownOff = !cmd.enabled;
      break;
    case 'countdown-extend':
      if (!s.countdown) throw new CommandError('Es läuft kein Countdown');
      s.countdown = extendCountdown(s.countdown, cmd.seconds, now);
      break;
    case 'board-rights':
      assertSlide(cmd.slideId);
      s.boardRights = { ...s.boardRights, [cmd.slideId]: cmd.rights };
      break;
    case 'pause-start':
    case 'pause-extend':
    case 'pause-end':
      applyPauseCommand(s, cmd, now);
      break;
    case 'post-status':
    case 'clear-responses':
    case 'board':
      break;
  }
  return s;
}

function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function runRoutes(app: FastifyInstance, db: Db, live: LiveHub) {
  const ownPresentation = requireAccess(db, 'presentation', 'host');
  const ownRun = requireAccess(db, 'run', 'host');
  const idParam = z.object({ id: z.coerce.number().int() });

  app.post('/api/presentations/:id/runs', ownPresentation, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const pres = await one<{ id: number }>(db, 'SELECT id FROM presentations WHERE id = ?', [id]);
    if (!pres) return reply.code(404).send({ error: 'Präsentation nicht gefunden' });
    // Probelauf und echte Durchführung laufen unabhängig nebeneinander – je eine pro Art.
    // `slideId`: im Editor ausgewählte Folie – dort beginnt die Durchführung (sonst bei der ersten sichtbaren)
    // `key`, `ago`: ohne Netz begonnen (Steuerpult im Browser) – Kennung gegen doppeltes Anlegen, Sekunden seit dem Start
    const { rehearsal, slideId, key, ago } = z
      .object({
        rehearsal: z.boolean().default(false),
        slideId: z.number().int().positive().optional(),
        key: z.string().max(64).optional(),
        ago: z.number().int().min(0).max(86_400).default(0),
      })
      .parse(request.body ?? {});
    // Nacheinander: Nach einem Funkloch kommen mehrere Versuche desselben Starts auf einmal an – nur der erste legt an
    return withRunLock(`start:${id}`, async () => {
      const live_ = await one<{ id: number; state: string }>(
        db,
        'SELECT id, state FROM runs WHERE presentation_id = ? AND ended_at IS NULL AND rehearsal = ?',
        [id, rehearsal ? 1 : 0],
      );
      if (live_) {
        const { slideId: at, startKey } = json<RunState>(live_.state);
        return { id: live_.id, slideId: at, own: !!key && startKey === key };
      }
      // Stand bei Beginn einer echten Durchführung als Version festhalten
      if (!rehearsal) await snapshotVersion(db, id, 'run', touchOf(request));
      const slides = await loadSlides(db, id);
      // Beginnt mit der gewählten Folie, sonst mit der ersten sichtbaren
      const chosen = slideId !== undefined && slides.some((s) => s.id === slideId) ? slideId : null;
      const state = initialRunState(
        chosen ??
          edgeSlide(
            slides.map((s) => s.id),
            'first',
            await loadSkipped(db, id),
          ),
      );
      if (key) state.startKey = key;
      applyStartHidden(state, slides, null);
      // Beginnt die Durchführung mit einer Datei-Folie, die sich selbst freigibt
      releaseOnShow(
        state,
        slides.find((s) => s.id === state.slideId),
      );
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const result = await exec(
            db,
            'INSERT INTO runs (presentation_id, code, display_token, state, rehearsal, started_at) VALUES (?, ?, ?, ?, ?, ?)',
            [
              id,
              newCode(),
              randomBytes(24).toString('base64url'),
              JSON.stringify(state),
              rehearsal ? 1 : 0,
              new Date(Date.now() - ago * 1000),
            ],
          );
          // Probelauf: gleich mit 30–50 simulierten Teilnehmenden, die von selbst antworten
          if (rehearsal) await startSimulation(db, result.insertId);
          return { id: result.insertId, slideId: state.slideId, own: true };
        } catch (err) {
          if (!isDuplicateKey(err)) throw err;
        }
      }
      throw new Error('Kein freier Code gefunden');
    });
  });

  app.get('/api/presentations/:id/runs', ownPresentation, async (request) => {
    const { id } = idParam.parse(request.params);
    const rows = await query<{
      id: number;
      code: string | null;
      started_at: Date;
      ended_at: Date | null;
      participants: number;
      rehearsal: number;
    }>(
      db,
      `SELECT r.id, r.code, r.started_at, r.ended_at, r.rehearsal,
              (SELECT COUNT(*) FROM participants p WHERE p.run_id = r.id) AS participants
         FROM runs r WHERE r.presentation_id = ? ORDER BY r.started_at DESC`,
      [id],
    );
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      participants: Number(r.participants),
      rehearsal: !!r.rehearsal,
    }));
  });

  /** Alle Probeläufe einer Präsentation löschen (auch einen laufenden). */
  app.delete('/api/presentations/:id/rehearsals', ownPresentation, async (request) => {
    const { id } = idParam.parse(request.params);
    const runs = await query<{ id: number }>(db, 'SELECT id FROM runs WHERE presentation_id = ? AND rehearsal = 1', [id]);
    for (const r of runs) live.end(r.id);
    await exec(db, 'DELETE FROM runs WHERE presentation_id = ? AND rehearsal = 1', [id]);
    return { deleted: runs.length };
  });

  app.post('/api/runs/:id/command', ownRun, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const parsed = hostCommand.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Ungültiger Befehl' });
    const cmd = parsed.data;
    // Nur Blätterbefehle des Steuerpults tragen eine Nummer (Offline-Modus)
    const sent = navStamp.safeParse(request.body).data?.sent;
    let removed: number | undefined;
    try {
      await withRunLock(id, async () => {
        const run = await loadRunState(db, id);
        if (!run) throw new CommandError('Durchführung nicht gefunden');
        if (run.ended) throw new CommandError('Diese Durchführung ist beendet');
        // Im Funkloch hängengebliebener Schritt: steckt schon in der übernommenen Position
        if (sent && isLate(run.state.resumed, sent)) return;
        if (sent) run.state.nav = sent;
        if (sent && cmd.action === 'resume') run.state.resumed = sent;
        const slides = await loadSlides(db, run.presentationId);

        if (cmd.action === 'unknown-remove') {
          // Verbundene und Personen im Live-Zustand (Handzeichen, Pause, Hilferuf) bleiben
          const keep = new Set([...live.connectedIds(id), ...stateParticipantIds(run.state)]);
          const result = await removeUnknown(db, id, keep);
          for (const pid of result.ids) live.forget(id, pid);
          removed = result.removed;
          return;
        }
        if (cmd.action === 'post-status') {
          const result = await exec(db, 'UPDATE posts SET status = ? WHERE id = ? AND run_id = ?', [cmd.status, cmd.postId, id]);
          if (result.affectedRows === 0) throw new CommandError('Beitrag nicht gefunden');
          // Beantwortet, ausgeblendet oder zurückgestellt: nicht mehr groß auf dem Beamer
          if (cmd.status !== 'visible' && run.state.spotlight === cmd.postId) {
            await saveRunState(db, id, { ...run.state, spotlight: null });
          }
          return;
        }
        if (isTeamsCommand(cmd)) {
          const teamsSlide = slides.find((s) => s.id === cmd.slideId);
          if (teamsSlide?.type !== 'teams') throw new CommandError('Keine Folie zum Gruppenbilden');
          if (cmd.action === 'teams-add' && cmd.tag !== null && cmd.tag >= teamsSlide.config.tags.length)
            throw new CommandError('Unbekannte Kennzeichnung');
          await saveRunState(db, id, await applyTeamsCommand(db, id, run.state, cmd));
          return;
        }
        if (isModerationCommand(cmd)) {
          await saveRunState(db, id, await applyModerationCommand(db, id, run.state, slides, cmd));
          return;
        }
        if (isTurnsCommand(cmd)) {
          await saveRunState(db, id, await applyTurnsCommand(db, id, run.state, slides, cmd));
          return;
        }
        if (cmd.action === 'step') {
          // Laufende Runde reihum: „Weiter“ ruft die nächste Person auf, nicht die nächste Folie
          const round = await roundStep(db, id, run.state, slides, cmd.delta);
          if (round) {
            await saveRunState(db, id, round);
            return;
          }
          // „Weiter“ führt durch die Folie (`slideStep`): Quizfrage starten/stoppen/auflösen, verborgene
          // Ergebnisse aufdecken, Gruppen einteilen, Dateien freigeben – dann erst blättern.
          // Nicht bei Schwarzbild/Pause (die beendet ein Schritt wie gewohnt).
          const current = slides.find((sl) => sl.id === run.state.slideId);
          const action = current && !run.state.blank && !run.state.pause ? slideStep(current, run.state, cmd.delta, Date.now()) : null;
          if (current && action) {
            const ids = slides.map((sl) => sl.id);
            if (action === 'teams' && current.type === 'teams') {
              // Ohne Personen mit Namen lässt sich nicht einteilen – dann normal weiterblättern
              try {
                await saveRunState(db, id, await applyTeamsCommand(db, id, run.state, teamsCommand(current.id, current.config)));
                return;
              } catch (err) {
                if (!(err instanceof CommandError)) throw err;
              }
            } else if (action === 'results') {
              await saveRunState(db, id, applyCommand(run.state, { action: 'results', visible: true }, ids));
              return;
            } else if (action === 'downloads') {
              await saveRunState(db, id, applyCommand(run.state, { action: 'downloads', slideId: current.id, released: true }, ids));
              return;
            } else if ((action === 'quiz-start' || action === 'quiz-close' || action === 'quiz-reveal') && current.type === 'quiz') {
              const next = applyCommand(run.state, { action, slideId: current.id }, ids);
              // Wie „Frage starten“: die Zeit läuft ab jetzt (Endzeit aus dem Zeitlimit der Frage)
              if (action === 'quiz-start') {
                const q = next.quiz[current.id]!;
                q.closesAt = q.openedAt! + current.config.timeLimit * 1000;
              }
              await saveRunState(db, id, next);
              return;
            }
          }
        }
        if (cmd.action === 'board') {
          const slide = slides.find((s) => s.id === cmd.slideId);
          if (slide?.type !== 'board') throw new CommandError('Keine Kartenwand');
          await applyBoardOp(db, id, slides, slide, cmd.op);
          return;
        }
        if (cmd.action === 'file-open') {
          // Gehört zur Datei der Folie (gilt auch für spätere Durchführungen) – wie Freigeben ein
          // Moderationsschritt, deshalb mit Recht „durchführen“; nur dieses eine Feld
          const slide = slides.find((s) => s.id === cmd.slideId);
          if (!slide || !hasDownloads(slide)) throw new CommandError('Keine Folie mit Dateien');
          const files = slide.config.files as SlideConfigs['download']['files'];
          if (!files.some((f) => f.id === cmd.fileId)) throw new CommandError('Datei nicht gefunden');
          const config = { ...slide.config, files: files.map((f) => (f.id === cmd.fileId ? { ...f, open: cmd.open } : f)) };
          await exec(db, 'UPDATE slides SET config = ?, rev = rev + 1 WHERE id = ?', [JSON.stringify(config), slide.id]);
          return;
        }
        if (cmd.action === 'clear-responses') {
          const slide = slides.find((s) => s.id === cmd.slideId);
          if (!slide) throw new CommandError('Folie nicht gefunden');
          if (slide.type === 'board') await clearBoardSlide(db, id, slide);
          await transaction(db, async (conn) => {
            await exec(conn, 'DELETE FROM responses WHERE run_id = ? AND slide_id = ?', [id, cmd.slideId]);
            // Kartenwand: Karten gehören zur Wand – nur das Sammeln löscht sie
            if (slide.type !== 'board' || slide.config.mode === 'collect')
              // Fragen gehören der ganzen Durchführung – alle Q&A-Folien zeigen dieselben
              await exec(conn, 'DELETE FROM posts WHERE run_id = ? AND slide_id IN (?)', [
                id,
                slide.type === 'qa' ? qaSlideIds(slides) : [cmd.slideId],
              ]);
          });
          const state = structuredClone(run.state);
          delete state.quiz[cmd.slideId];
          delete state.sentence[cmd.slideId];
          if (state.teams) delete state.teams[cmd.slideId];
          if (state.teamDone) delete state.teamDone[cmd.slideId];
          // Probelauf: Zeitplan des simulierten Publikums neu starten – sonst antworten alle Fälligen auf einmal
          if (state.sim?.slideId === cmd.slideId) state.sim = { ...state.sim, at: Date.now() };
          await saveRunState(db, id, state);
          return;
        }
        if (cmd.action === 'quiz-start') {
          const slide = slides.find((s) => s.id === cmd.slideId);
          if (slide?.type !== 'quiz') throw new CommandError('Keine Quizfrage');
          const next = applyCommand(
            run.state,
            cmd,
            slides.map((s) => s.id),
          );
          const q = next.quiz[cmd.slideId]!;
          q.closesAt = q.openedAt! + slide.config.timeLimit * 1000;
          await saveRunState(db, id, next);
          return;
        }
        if (cmd.action === 'spotlight' && cmd.postId !== null) {
          const post = await one<{ id: number }>(db, "SELECT id FROM posts WHERE id = ? AND run_id = ? AND status = 'visible'", [
            cmd.postId,
            id,
          ]);
          if (!post) throw new CommandError('Nur freigegebene, offene Beiträge können eingeblendet werden');
        }
        const now = Date.now();
        const next = applyCommand(
          run.state,
          cmd,
          slides.map((s) => s.id),
          now,
          await stepsWithPodium(db, id, slides),
          await loadSchedule(db, run.presentationId),
          await loadSkipped(db, run.presentationId),
        );
        // Pausen-Folie erreicht: die Pause startet mit ihrer voreingestellten Dauer
        if (next.slideId !== run.state.slideId) {
          startSlidePause(
            next,
            slides.find((s) => s.id === next.slideId),
            now,
          );
          applyStartHidden(next, slides, run.state.slideId);
          releaseOnShow(
            next,
            slides.find((s) => s.id === next.slideId),
          );
          // Nachzügler, die noch auf der Gruppen-Folie dazukamen, nicht ohne Gruppe zurücklassen
          const filled = await placeLatecomersOnEnter(db, id, next, slides, (pid) => live.connected(id, pid));
          if (filled) {
            await saveRunState(db, id, filled);
            return;
          }
        }
        await saveRunState(db, id, next);
      });
    } catch (err) {
      if (err instanceof CommandError) return reply.code(409).send({ error: err.message });
      throw err;
    }
    live.notify(id, true);
    return { ok: true, ...(removed !== undefined && { removed }) };
  });

  app.post('/api/runs/:id/end', ownRun, async (request) => {
    const { id } = idParam.parse(request.params);
    // `protocol`: Fotoprotokoll gleich mit den Teilnehmenden teilen – alle Folien, Beiträge und
    // freigegebenen Dateien, aber ohne Namen (auch ein schon geteilter Link zeigt danach keine mehr)
    const { protocol } = z.object({ protocol: z.boolean().default(false) }).parse(request.body ?? {});
    if (protocol) {
      await exec(
        db,
        `UPDATE runs SET protocol_token = COALESCE(protocol_token, ?), protocol_names = 0, protocol_slides = 1, protocol_files = 1
          WHERE id = ?`,
        [randomBytes(24).toString('base64url'), id],
      );
    }
    await exec(db, 'UPDATE runs SET ended_at = UTC_TIMESTAMP(3), code = NULL WHERE id = ? AND ended_at IS NULL', [id]);
    live.end(id, await endedLinks(db, id));
    return { ok: true };
  });

  /** Folien und Ergebnisse für Teilnehmende freigeben (eigener, zufälliger Link) oder zurückziehen. */
  app.post('/api/runs/:id/handout', ownRun, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    const token = enabled ? randomBytes(24).toString('base64url') : null;
    const result = await exec(
      db,
      enabled
        ? 'UPDATE runs SET handout_token = COALESCE(handout_token, ?) WHERE id = ?'
        : 'UPDATE runs SET handout_token = ? WHERE id = ?',
      [token, id],
    );
    if (result.affectedRows === 0) return reply.code(404).send({ error: 'Durchführung nicht gefunden' });
    live.notify(id, true);
    const run = await one<{ handout_token: string | null }>(db, 'SELECT handout_token FROM runs WHERE id = ?', [id]);
    return { handoutUrl: run?.handout_token ? `/h/${run.handout_token}` : null };
  });

  /**
   * Beginn und Ende einer beendeten Durchführung nachträglich korrigieren
   * (z. B. erst am nächsten Tag beendet) – bestimmt die Dauer im Archiv und Fotoprotokoll.
   */
  app.patch('/api/runs/:id/times', ownRun, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const body = z
      .object({ startedAt: z.string().datetime({ offset: true }), endedAt: z.string().datetime({ offset: true }) })
      .parse(request.body);
    const started = new Date(body.startedAt);
    const ended = new Date(body.endedAt);
    if (ended.getTime() <= started.getTime()) return reply.code(400).send({ error: 'Das Ende muss nach dem Beginn liegen' });
    if (ended.getTime() > Date.now() + 60_000) return reply.code(400).send({ error: 'Das Ende darf nicht in der Zukunft liegen' });
    const result = await exec(db, 'UPDATE runs SET started_at = ?, ended_at = ? WHERE id = ? AND ended_at IS NOT NULL', [
      started,
      ended,
      id,
    ]);
    if (result.affectedRows === 0) return reply.code(409).send({ error: 'Nur beendete Durchführungen lassen sich anpassen' });
    return { ok: true };
  });

  app.post('/api/runs/:id/display-token', ownRun, async (request) => {
    const { id } = idParam.parse(request.params);
    await exec(db, 'UPDATE runs SET display_token = ? WHERE id = ?', [randomBytes(24).toString('base64url'), id]);
    live.dropDisplays(id);
    live.notify(id, true);
    return { ok: true };
  });

  // Archivdaten löschen darf nur der Eigentümer
  app.delete('/api/runs/:id', requireAccess(db, 'run', 'owner'), async (request) => {
    const { id } = idParam.parse(request.params);
    live.end(id);
    await exec(db, 'DELETE FROM runs WHERE id = ?', [id]);
    return { ok: true };
  });

  /** Vollständige Ergebnisse aller Folien – für das Archiv nach dem Vortrag. */
  app.get('/api/runs/:id/results', ownRun, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const data = await runResults(db, id);
    if (!data) return reply.code(404).send({ error: 'Durchführung nicht gefunden' });
    return data;
  });

  app.get('/api/runs/:id/export.csv', ownRun, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    const file = await exportCsv(db, id);
    if (!file) return reply.code(404).send({ error: 'Durchführung nicht gefunden' });
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', contentDisposition(file.name));
    return file.csv;
  });
}

/** Einordnen als Text: festgelegte Kategorien, sonst alle gewählten mit Stimmen (meiste zuerst) */
export function choiceSummary(
  config: Pick<SlideConfigs['board'], 'choices'>,
  counts: number[] | undefined,
  chosen: number[] | undefined,
): string | null {
  if (chosen && chosen.length > 0) return `${chosen.map((i) => config.choices[i] ?? `#${i + 1}`).join(', ')} (festgelegt)`;
  const parts = (counts ?? [])
    .map((n, i) => ({ n, i }))
    .filter((e) => e.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((e) => `${config.choices[e.i] ?? `#${e.i + 1}`} ${e.n}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Kartenwand in der Freigabe: nur Gruppen (Überschriften) mit Zählungen, Feldern,
 * Punkten und Einschätzungen – nie die Texte einzelner Karten.
 */
function handoutBoard(config: SlideConfigs['board'], board: BoardSummary, results: SlideResults | null, headline: string): HandoutSlide[] {
  const { view } = board;
  const groupName = (key: string) => {
    const parsed = parseBoardKey(key);
    return parsed?.kind === 'group' ? (view.groups.find((g) => g.id === parsed.id) ?? null) : null;
  };
  const entry = (key: string): HandoutBoardEntry | null => {
    const g = groupName(key);
    if (!g) return null;
    const place = view.places[key];
    // Endgültige Stufen: Festlegung der Moderation, Kennzeichnungen oder Durchschnitt der Stimmen
    const levels = config.mode === 'rate' ? finalLevels(config, view, results?.type === 'board' ? results : null, key) : [];
    return {
      label: g.name,
      cards: g.cards,
      place: place ? [config.lanes[place.lane]?.title, config.lanes[place.lane]?.cells[place.cell]].filter(Boolean).join(' · ') : null,
      dots: config.mode === 'dots' && results?.type === 'board' ? (results.dots[key] ?? 0) : null,
      rating: levels.some((v) => v !== null) ? levelsText(config, levels) : null,
      fields: [],
      choices:
        config.mode === 'choose'
          ? choiceSummary(config, results?.type === 'board' ? results.picks[key] : undefined, view.chosen[key])
          : null,
      tags: tagCountText(view.tags, view.tagCounts[key]) || null,
    };
  };
  let keys: string[];
  switch (config.mode) {
    case 'collect':
      return [];
    case 'cluster':
      keys = view.groups.map((g) => groupKey(g.id));
      break;
    case 'table':
      keys = view.rows.map((r) => r.key);
      break;
    case 'dots': {
      const dots = results?.type === 'board' ? results.dots : {};
      keys = [...view.targets].sort((a, b) => (dots[b] ?? 0) - (dots[a] ?? 0));
      break;
    }
    default:
      keys = view.targets;
  }
  const entries = keys.flatMap((key) => {
    const e = entry(key);
    if (!e) return [];
    if (config.mode === 'table') e.fields = view.rows.find((r) => r.key === key)?.fields ?? [];
    return [e];
  });
  if (entries.length === 0) return [];
  return [{ type: 'board', headline, mode: config.mode, columns: config.mode === 'table' ? config.columns : [], entries }];
}

/** Freigabe-Zustand des Fotoprotokolls für den Host */
export function protocolShareState(row: {
  protocol_token: string | null;
  protocol_names: number;
  protocol_slides: number;
  protocol_files: number;
  protocol_expires: Date | null;
}) {
  return row.protocol_token
    ? {
        url: `/p/${row.protocol_token}`,
        names: !!row.protocol_names,
        slides: !!row.protocol_slides,
        files: !!row.protocol_files,
        expiresAt: row.protocol_expires,
      }
    : null;
}

export async function runResults(db: Db, runId: number) {
  const run = await one<
    BrandRow & {
      id: number;
      presentation_id: number;
      title: string;
      state: string;
      started_at: Date;
      ended_at: Date | null;
      protocol_token: string | null;
      protocol_names: number;
      protocol_slides: number;
      protocol_files: number;
      protocol_expires: Date | null;
    }
  >(
    db,
    `SELECT r.id, r.presentation_id, p.title, r.state, r.started_at, r.ended_at, r.protocol_token, r.protocol_names, r.protocol_slides,
            r.protocol_files, r.protocol_expires, ${BRAND_COLUMNS}
       FROM runs r JOIN presentations p ON p.id = r.presentation_id LEFT JOIN brands b ON b.id = p.brand_id WHERE r.id = ?`,
    [runId],
  );
  if (!run) return null;
  const state = json<RunState>(run.state);
  const slides = await loadSlides(db, run.presentation_id);
  const responses = await query<{ slide_id: number; participant_id: number; payload: string; round: number }>(
    db,
    'SELECT slide_id, participant_id, payload, round FROM responses WHERE run_id = ?',
    [runId],
  );
  const posts = await query<{
    id: number;
    slide_id: number;
    participant_id: number | null;
    author_name: string | null;
    text: string;
    column_index: number | null;
    status: string;
    votes: number;
  }>(
    db,
    'SELECT id, slide_id, participant_id, author_name, text, column_index, status, votes FROM posts WHERE run_id = ? ORDER BY votes DESC, created_at',
    [runId],
  );
  const participants = (await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM participants WHERE run_id = ?', [runId]))?.n ?? 0;
  // Namen für Archiv und Fotoprotokoll (Gruppen, Beiträge, Karten) – nie in der Freigabe
  const names = new Map(
    (await query<{ id: number; name: string }>(db, 'SELECT id, name FROM participants WHERE run_id = ? AND name IS NOT NULL', [runId])).map(
      (r) => [r.id, r.name],
    ),
  );

  const notes = await loadRunNotes(db, runId);
  // Ausgeblendete Folien erscheinen in Archiv, Freigabe und Fotoprotokoll nur mit Ergebnissen
  const skipped = await loadSkipped(db, run.presentation_id);
  // Wand-Schritte (Clustern, Felder, Tabelle …) speichern ihr Ergebnis in board_places
  const boardPlaced = new Set(
    (await query<{ slide_id: number }>(db, 'SELECT DISTINCT slide_id FROM board_places WHERE run_id = ?', [runId])).map((r) => r.slide_id),
  );
  const shown = slides.filter(
    (s) =>
      !skipped.has(s.id) ||
      notes.has(s.id) ||
      responses.some((r) => r.slide_id === s.id) ||
      posts.some((p) => p.slide_id === s.id) ||
      boardPlaced.has(s.id) ||
      (state.teams?.[s.id]?.length ?? 0) > 0,
  );

  return {
    id: run.id,
    presentationId: run.presentation_id,
    title: run.title,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    participants: Number(participants),
    brand: brandView(run),
    // Geteiltes Fotoprotokoll (nur für den Host; protocolData entfernt es wieder)
    protocol: protocolShareState(run),
    slides: await Promise.all(
      shown.map(async (slide) => {
        const own = responses.filter((r) => r.slide_id === slide.id);
        // Satz-Spiel: Ergebnis ist der gebaute Satz, nicht die letzte Runde.
        const relevant = slide.type === 'sentence' ? own.filter((r) => r.round === sentenceState(state, slide.id).round) : own;
        return {
          id: slide.id,
          type: slide.type,
          typeLabel: SLIDE_TYPE_LABELS[slide.type],
          headline: slideHeadline(slide),
          config: slide.config,
          /** Protokollnotiz der Moderation (nicht die Sprechernotizen) */
          note: notes.get(slide.id) ?? null,
          results: computeResults(
            slide,
            relevant.map((r) => json(r.payload)),
          ),
          responses: isPostType(slide.type) ? posts.filter((p) => p.slide_id === slide.id).length : own.length,
          posts: posts
            .filter((p) => p.slide_id === slide.id)
            .map((p) => ({
              id: p.id,
              // Q&A speichert den Namen, sonst der Name der Person, falls sie einen angegeben hat
              authorName: p.author_name ?? (p.participant_id !== null ? (names.get(p.participant_id) ?? null) : null),
              text: p.text,
              column: p.column_index,
              status: p.status,
              votes: p.votes,
            })),
          sentence: slide.type === 'sentence' ? sentenceText(slide, state) : null,
          quiz: slide.type === 'quiz' ? effectiveQuiz(state, slide.id, Date.now()) : null,
          board: slide.type === 'board' ? await boardSummary(db, runId, slides, slide, boardRights(state, slide), names) : null,
          teams:
            slide.type === 'teams'
              ? (state.teams?.[slide.id] ?? []).map((ids, i) => ({
                  name: teamName(i),
                  members: ids.flatMap((id) => names.get(id) ?? []).sort((a, b) => a.localeCompare(b, 'de')),
                }))
              : null,
          // Aufgabe mit Gruppen der Einteilung davor und Stand des Abhakens
          tasks:
            slide.type === 'tasks'
              ? taskSummary(
                  slide.config,
                  assignmentAt(slides, slides.indexOf(slide), state.teams)?.teams ?? null,
                  own.map((r) => ({ participantId: r.participant_id, payload: json(r.payload) })),
                  names,
                  { slideId: slide.id },
                )
              : null,
        };
      }),
    ),
  };
}

/**
 * Öffentliche Freigabe einer Durchführung: Folien und zusammengefasste Ergebnisse.
 * Bewusst ohne Freitexte, Namen, Fragen, Kommentare und Rangliste – was einzelne
 * Personen geschrieben haben, gehört nicht in einen weitergegebenen Link.
 */
export async function handoutData(db: Db, token: string) {
  const run = await one<{ id: number }>(
    db,
    'SELECT id FROM runs WHERE handout_token = ? AND presentation_id IN (SELECT id FROM presentations WHERE deleted_at IS NULL)',
    [token],
  );
  if (!run) return null;
  const data = await runResults(db, run.id);
  if (!data) return null;
  const brandRow = await one<BrandRow>(
    db,
    `SELECT ${BRAND_COLUMNS} FROM runs r JOIN presentations p ON p.id = r.presentation_id LEFT JOIN brands b ON b.id = p.brand_id WHERE r.id = ?`,
    [run.id],
  );
  const slides: HandoutSlide[] = data.slides.flatMap((s, position): HandoutSlide[] => {
    if (s.type === 'image') {
      const c = s.config as SlideConfigs['image'];
      return [{ type: 'image', title: c.title, image: assetUrl(c.asset), width: c.width, height: c.height }];
    }
    if (s.type === 'content') {
      const c = s.config as SlideConfigs['content'];
      return [{ type: 'content', title: c.title, body: c.body }];
    }
    if (s.type === 'sentence') {
      // Nur Sätze, an die wirklich Wörter angehängt wurden
      const start = sentenceStart((s.config as SlideConfigs['sentence']).start);
      return s.sentence && s.sentence !== start ? [{ type: 'sentence', headline: s.headline, sentence: s.sentence }] : [];
    }
    if (s.type === 'tasks' && s.tasks) {
      // Nur die Aufgabe und Zahlen – Gruppen, Namen, Treffpunkte und Unterlagen bleiben draußen
      const t = s.tasks;
      return [
        {
          type: 'tasks',
          title: t.title,
          body: t.body,
          steps: t.steps,
          finished: t.checkable ? t.finished.length + t.finishedUnnamed : null,
          byGroup: t.byGroup,
        },
      ];
    }
    if (s.type === 'board') return s.board ? handoutBoard(s.config as SlideConfigs['board'], s.board, s.results, s.headline) : [];
    if (!s.results || s.results.voters === 0) return [];
    if (!['choice', 'scale', 'wordcloud', 'ranking', 'quiz', 'feedback'].includes(s.type)) return []; // Inhalte einzelner Personen
    const results = s.results.type === 'feedback' ? { ...s.results, comments: [] } : s.results;
    return [{ type: 'results', slide: { id: s.id, type: s.type, position, config: s.config } as PublicSlide, results }];
  });
  const result: HandoutData = {
    title: data.title,
    date: data.startedAt.toISOString(),
    brand: brandRow ? brandView(brandRow) : null,
    slides,
  };
  return result;
}
