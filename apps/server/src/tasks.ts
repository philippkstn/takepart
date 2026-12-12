import {
  assignmentAt,
  groupChecks,
  groupTaskOpen,
  groupTaskProgress,
  isCheckable,
  setTaskHelp,
  taskCheckUpdates,
  taskDoneByGroup,
  taskHelpKey,
  taskHelpList,
  taskOpen,
  taskProgress,
  teamIndexOf,
  usesGroups,
  checksOf,
  type HostCommand,
  type ParticipantTaskView,
  type RunState,
  type Slide,
  type TaskGroupView,
  type TaskHelpEntry,
  type TaskOpenPerson,
  type TaskProgress,
  type TeamAssignment,
} from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { exec, json, query, type Db } from './db.ts';
import { CommandError } from './errors.ts';
import type { LiveHub } from './live.ts';
import { PARTICIPANT_HEADER, participantByToken } from './participants.ts';
import { loadRunState, withRunLock } from './runs.ts';
import { loadSlides, type Snapshot } from './snapshot.ts';

/**
 * Aufgaben-Folie: Abhaken (auch gemeinsam je Gruppe) und „Wir brauchen Hilfe“.
 * Haken liegen je Person in `responses`, der Stand einer Gruppe wird beim Lesen
 * abgeleitet (taskChecks.ts in shared); Hilferufe in `RunState.taskHelp`.
 */

type TasksSlide = Extract<Slide, { type: 'tasks' }>;

/** Einteilung, nach der die Folie arbeitet (nur wenn sie Gruppen nutzt) */
function tasksAssignment(slides: Slide[], index: number, slide: TasksSlide, state: RunState): TeamAssignment | null {
  return usesGroups(slide.config) ? assignmentAt(slides, index, state.teams) : null;
}

function currentTasks(snap: Snapshot): { slide: TasksSlide; assignment: TeamAssignment | null } | null {
  const slide = snap.current;
  if (slide?.type !== 'tasks') return null;
  return { slide, assignment: tasksAssignment(snap.slides, snap.index, slide, snap.run.state) };
}

/** Haken je Unteraufgabe und wer fertig ist – bei „nur anzeigen“ null, bei Gruppen-Fertig je Gruppe */
export function taskProgressView(snap: Snapshot): TaskProgress | null {
  const ctx = currentTasks(snap);
  if (!ctx || !isCheckable(ctx.slide.config)) return null;
  const { slide, assignment } = ctx;
  return taskDoneByGroup(slide.config, assignment)
    ? groupTaskProgress(slide.config, assignment!.teams, snap.responses, snap.names)
    : taskProgress(slide.config, snap.responses, snap.names);
}

/** Noch nicht fertig (nur Steuerpult): Personen bzw. Gruppen */
export function taskOpenView(snap: Snapshot): TaskOpenPerson[] | null {
  const ctx = currentTasks(snap);
  if (!ctx || !isCheckable(ctx.slide.config)) return null;
  const { slide, assignment } = ctx;
  return taskDoneByGroup(slide.config, assignment)
    ? groupTaskOpen(slide.config, assignment!.teams, snap.responses, snap.names)
    : taskOpen(slide.config, snap.responses, snap.names);
}

/** Wer Hilfe braucht (nur Steuerpult) */
export function taskHelpView(snap: Snapshot): TaskHelpEntry[] | null {
  const ctx = currentTasks(snap);
  if (!ctx) return null;
  return taskHelpList(snap.run.state.taskHelp?.[ctx.slide.id], ctx.assignment?.teams.length ?? 0, snap.names);
}

/**
 * Gruppenliste (`taskGroupsView`) an Abhaken und Gruppen-Fertig anpassen: „nur anzeigen“ →
 * keine Fertig-Zahlen; meldet die Gruppe fertig → `stepsDone` je Gruppe, fertig = alle
 * Unteraufgaben (dann zählen alle Mitglieder als fertig, damit die Sortierung stimmt).
 */
export function withTaskChecks<G extends TaskGroupView>(snap: Snapshot, groups: G[] | null): G[] | null {
  const ctx = currentTasks(snap);
  if (!groups || !ctx) return groups;
  const { slide, assignment } = ctx;
  if (!isCheckable(slide.config)) return groups.map((g) => ({ ...g, finished: 0, finishedNames: [] }));
  if (!taskDoneByGroup(slide.config, assignment)) return groups;
  return groups.map((g, i) => {
    const stepsDone = groupChecks(slide.config, assignment!.teams[i] ?? [], snap.responses).length;
    return { ...g, stepsDone, finished: stepsDone >= slide.config.steps.length ? g.members.length : 0, finishedNames: [] };
  });
}

/** Eigener Stand auf dem Handy: eigene Haken bzw. die der eigenen Gruppe – nie fremder Gruppen */
export function participantTaskView(snap: Snapshot, participantId: number): ParticipantTaskView | null {
  const ctx = currentTasks(snap);
  if (!ctx) return null;
  const { slide, assignment } = ctx;
  const team = teamIndexOf(assignment, participantId);
  const byGroup = team !== null && taskDoneByGroup(slide.config, assignment);
  const own = snap.responses.find((r) => r.participantId === participantId);
  return {
    done: byGroup ? groupChecks(slide.config, assignment!.teams[team]!, snap.responses) : checksOf(slide.config, own?.payload),
    byGroup,
    help: taskHelpKey(team, participantId) in (snap.run.state.taskHelp?.[slide.id] ?? {}),
  };
}

export type TaskHelpCommand = Extract<HostCommand, { action: 'task-help-clear' }>;

/** Hilferuf als erledigt markieren (verändert `s`) */
export function applyTaskHelpCommand(s: RunState, cmd: TaskHelpCommand, now: number) {
  s.taskHelp = setTaskHelp(s.taskHelp, cmd.slideId, cmd.key, false, now);
}

export function taskRoutes(app: FastifyInstance, db: Db, live: LiveHub) {
  const limit = {
    config: {
      rateLimit: {
        max: 120,
        timeWindow: '1 minute',
        keyGenerator: (req: FastifyRequest) => String(req.headers[PARTICIPANT_HEADER] ?? req.ip),
      },
    },
  };

  /** Gemeinsame Prüfung: aktuelle Aufgaben-Folie, Einteilung, eigene Gruppe */
  async function context(p: { id: number; runId: number }, slideId: number) {
    const run = await loadRunState(db, p.runId);
    if (!run || run.ended) throw new CommandError('Diese Präsentation ist beendet');
    if (run.state.slideId !== slideId) throw new CommandError('Diese Folie ist nicht mehr aktiv');
    const slides = await loadSlides(db, run.presentationId);
    const index = slides.findIndex((s) => s.id === slideId);
    const slide = slides[index];
    if (slide?.type !== 'tasks') throw new CommandError('Hier gibt es keine Aufgabe');
    const assignment = tasksAssignment(slides, index, slide, run.state);
    return { run, slide, assignment, team: teamIndexOf(assignment, p.id) };
  }

  /** Person prüfen, unter der Sperre der Durchführung schreiben, danach alle Ansichten neu */
  async function participantWrite(request: FastifyRequest, reply: FastifyReply, fn: (p: { id: number; runId: number }) => Promise<void>) {
    const header = request.headers[PARTICIPANT_HEADER];
    const p = await participantByToken(db, typeof header === 'string' ? header : undefined);
    if (!p) return reply.code(401).send({ error: 'Bitte erneut beitreten – die Sitzung ist abgelaufen' });
    try {
      await withRunLock(p.runId, () => fn(p));
    } catch (err) {
      if (err instanceof CommandError) return reply.code(409).send({ error: err.message });
      throw err;
    }
    live.notify(p.runId);
    return { ok: true };
  }

  /**
   * Eine Unteraufgabe ab- oder anhaken. Geschickt wird nur die Änderung (nicht der ganze
   * Stand), unter der Sperre der Durchführung – gleichzeitige Klicks in einer Gruppe gehen
   * so nicht verloren, und Aufheben gilt für die ganze Gruppe.
   */
  app.post('/api/p/task-check', limit, async (request, reply) => {
    const body = z.object({ slideId: z.number().int(), step: z.number().int().min(0).max(20), done: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Ungültige Eingabe' });
    const { slideId, step, done } = body.data;
    return participantWrite(request, reply, async (p) => {
      const { slide, run, assignment, team } = await context(p, slideId);
      if (!isCheckable(slide.config)) throw new CommandError('Hier wird nichts abgehakt');
      if (run.state.locked.includes(slideId)) throw new CommandError('Die Aufgabe ist geschlossen');
      if (step >= slide.config.steps.length) throw new CommandError('Unbekannte Unteraufgabe');
      const members = team !== null && taskDoneByGroup(slide.config, assignment) ? assignment!.teams[team]! : null;
      const ids = members ?? [p.id];
      const rows = await query<{ participant_id: number; payload: string }>(
        db,
        `SELECT participant_id, payload FROM responses WHERE run_id = ? AND slide_id = ? AND participant_id IN (${ids.map(() => '?').join(',')})`,
        [p.runId, slideId, ...ids],
      );
      const updates = taskCheckUpdates(
        slide.config,
        rows.map((r) => ({ participantId: r.participant_id, payload: json(r.payload) })),
        p.id,
        members,
        step,
        done,
      );
      for (const u of updates) {
        await exec(
          db,
          'INSERT INTO responses (run_id, slide_id, participant_id, round, payload) VALUES (?, ?, ?, 1, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload)',
          [p.runId, slideId, u.participantId, JSON.stringify({ done: u.done })],
        );
      }
    });
  });

  /** „Wir brauchen Hilfe“ – mit Gruppe für die Gruppe, sonst für sich; zurücknehmbar */
  app.post('/api/p/task-help', limit, async (request, reply) => {
    const body = z.object({ slideId: z.number().int(), help: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Ungültige Eingabe' });
    const { slideId, help } = body.data;
    return participantWrite(request, reply, async (p) => {
      const ctx = await context(p, slideId);
      const key = taskHelpKey(ctx.team, p.id);
      const state: RunState = { ...ctx.run.state, taskHelp: setTaskHelp(ctx.run.state.taskHelp, slideId, key, help, Date.now()) };
      await exec(db, 'UPDATE runs SET state = ? WHERE id = ?', [JSON.stringify(state), p.runId]);
    });
  });
}
