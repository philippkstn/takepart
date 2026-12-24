import {
  assignmentAt,
  currentTaskStep,
  finishedIds,
  latestFirst,
  groupPlace,
  groupTask,
  roleSeed,
  taskRoles,
  teamIndexOf,
  type TaskGroupView,
  type TaskTeamView,
  fillTeams,
  latecomerTarget,
  makeTeams,
  type HostCommand,
  type ParticipantTeam,
  type ResponsePayloads,
  type RunState,
  type TeamMember,
  type TeamPerson,
  type TeamsView,
  type Slide,
  usesGroups,
} from '@slides/shared';
import { randomBytes } from 'node:crypto';
import { exec, json, query, type Conn } from './db.ts';
import { CommandError } from './errors.ts';
import type { Snapshot } from './snapshot.ts';

/**
 * Gruppen bilden: Eingeteilt werden alle Personen mit Namen; die Kennzeichnung
 * (z. B. Rolle) kommt aus ihrer Antwort auf die Folie. Die Einteilung liegt in
 * `RunState.teams[slideId]` – ein Neustart verliert also nichts.
 */

export type TeamsCommand = Extract<HostCommand, { action: 'teams-make' | 'teams-fill' | 'teams-move' | 'teams-clear' | 'teams-add' }>;

export const isTeamsCommand = (cmd: HostCommand): cmd is TeamsCommand => cmd.action.startsWith('teams-');

export const teamName = (index: number) => `Gruppe ${index + 1}`;

/**
 * Kennzeichnung je Person für eine „Gruppen bilden“-Folie: die Antwort auf dieser
 * Folie, sonst die letzte auf einer anderen Gruppen-Folie mit denselben
 * Kennzeichnungen – so muss niemand seine Rolle zweimal angeben.
 */
export async function loadTeamTags(db: Conn, runId: number, slideId: number): Promise<Map<number, number | null>> {
  const rows = await query<{ participant_id: number; slide_id: number; payload: string; config: string }>(
    db,
    `SELECT r.participant_id, r.slide_id, r.payload, s.config FROM responses r JOIN slides s ON s.id = r.slide_id
      WHERE r.run_id = ? AND s.type = 'teams' ORDER BY r.slide_id = ?, r.updated_at, r.id`,
    [runId, slideId],
  );
  const own = rows.find((r) => r.slide_id === slideId);
  const current = own ? json<{ tags: string[] }>(own.config).tags : null;
  const tagsOf = await query<{ config: string }>(db, 'SELECT config FROM slides WHERE id = ?', [slideId]);
  const wanted = JSON.stringify(current ?? (tagsOf[0] ? json<{ tags: string[] }>(tagsOf[0].config).tags : []));
  const tags = new Map<number, number | null>();
  // Spätere Zeilen überschreiben frühere; die eigene Folie kommt zuletzt
  for (const r of rows) {
    if (r.slide_id !== slideId && JSON.stringify(json<{ tags: string[] }>(r.config).tags) !== wanted) continue;
    tags.set(r.participant_id, json<ResponsePayloads['teams']>(r.payload).tag);
  }
  return tags;
}

async function loadPeople(db: Conn, runId: number, slideId: number): Promise<TeamPerson[]> {
  const rows = await query<{ id: number }>(db, 'SELECT id FROM participants WHERE run_id = ? AND name IS NOT NULL ORDER BY id', [runId]);
  const tags = await loadTeamTags(db, runId, slideId);
  return rows.map((r) => ({ id: r.id, tag: tags.get(r.id) ?? null }));
}

/**
 * Wer nach der Einteilung einen Namen bekommt (später beigetreten, wiedergekommen), kommt
 * gleich in die kleinste passende Gruppe der gerade geltenden Einteilung – sonst stünde
 * die Person bei Aufgaben und Breakout ohne Gruppe da, und die Moderation müsste zurück
 * auf die Gruppen-Folie. Gibt den neuen Zustand zurück oder null, wenn nichts zu tun ist.
 */
export async function placeLatecomer(
  db: Conn,
  runId: number,
  state: RunState,
  slides: Pick<Slide, 'id' | 'type'>[],
  participantId: number,
): Promise<RunState | null> {
  const index = slides.findIndex((s) => s.id === state.slideId);
  const target = latecomerTarget(slides, index, state.teams, participantId);
  return target === null ? null : fillInto(db, runId, state, target, [participantId]);
}

/**
 * Folie hinter der Gruppen-Folie erreicht: Wer dort noch nach der Einteilung beigetreten ist
 * und keine Gruppe hat, kommt jetzt dazu – nur Verbundene (`online`), damit Gegangene, die
 * die Moderation herausgenommen hat, nicht zurückkehren.
 */
export async function placeLatecomersOnEnter(
  db: Conn,
  runId: number,
  state: RunState,
  slides: Pick<Slide, 'id' | 'type'>[],
  online: (participantId: number) => boolean,
): Promise<RunState | null> {
  const index = slides.findIndex((s) => s.id === state.slideId);
  const assignment = slides[index]?.type === 'teams' ? null : assignmentAt(slides, index, state.teams);
  if (!assignment) return null;
  const assigned = new Set(assignment.teams.flat());
  const rows = await query<{ id: number }>(db, 'SELECT id FROM participants WHERE run_id = ? AND name IS NOT NULL ORDER BY id', [runId]);
  const ids = rows.map((r) => r.id).filter((id) => !assigned.has(id) && online(id));
  return ids.length ? fillInto(db, runId, state, assignment.slideId, ids) : null;
}

async function fillInto(db: Conn, runId: number, state: RunState, slideId: number, ids: number[]): Promise<RunState> {
  const key = String(slideId);
  const tags = await loadTeamTags(db, runId, slideId);
  const tagOf = (id: number) => tags.get(id) ?? null;
  const people = ids.map((id) => ({ id, tag: tagOf(id) }));
  const teams = fillTeams(state.teams![key]!, people, tagOf, Math.random, state.teamPools?.[key]);
  return { ...state, teams: { ...state.teams, [key]: teams } };
}

/** Neuer Zustand nach einem Gruppen-Befehl (braucht Personen und Kennzeichnungen aus der Datenbank). */
export async function applyTeamsCommand(db: Conn, runId: number, state: RunState, cmd: TeamsCommand): Promise<RunState> {
  const next: RunState = structuredClone(state);
  const teams = { ...next.teams };
  const key = String(cmd.slideId);
  const current = teams[key] ?? [];
  switch (cmd.action) {
    case 'teams-make': {
      const people = await loadPeople(db, runId, cmd.slideId);
      if (people.length === 0) throw new CommandError('Noch niemand hat einen Namen eingegeben');
      teams[key] = makeTeams(people, { mode: cmd.mode, n: cmd.n, mix: cmd.mix, pools: cmd.pools });
      next.teamPools = { ...next.teamPools };
      if (cmd.pools) next.teamPools[key] = cmd.pools;
      else delete next.teamPools[key];
      break;
    }
    case 'teams-fill': {
      if (current.length === 0) throw new CommandError('Erst Gruppen bilden');
      const people = await loadPeople(db, runId, cmd.slideId);
      const assigned = new Set(current.flat());
      const tags = new Map(people.map((p) => [p.id, p.tag]));
      teams[key] = fillTeams(
        current,
        people.filter((p) => !assigned.has(p.id)),
        (id) => tags.get(id) ?? null,
        Math.random,
        next.teamPools?.[key],
      );
      break;
    }
    case 'teams-move': {
      if (cmd.team !== null && cmd.team >= current.length) throw new CommandError('Unbekannte Gruppe');
      const without = current.map((t) => t.filter((id) => id !== cmd.participantId));
      if (cmd.team !== null) without[cmd.team]!.push(cmd.participantId);
      teams[key] = without;
      break;
    }
    case 'teams-clear':
      delete teams[key];
      if (next.teamPools) {
        next.teamPools = { ...next.teamPools };
        delete next.teamPools[key];
      }
      break;
    case 'teams-add': {
      // Ohne Gerät: eigener Eintrag mit zufälligem Token, das nie jemand erhält
      const result = await exec(db, 'INSERT INTO participants (run_id, token, name, host_added) VALUES (?, ?, ?, 1)', [
        runId,
        randomBytes(24).toString('base64url'),
        cmd.name,
      ]);
      const id = result.insertId;
      if (cmd.tag !== null) {
        await exec(db, 'INSERT INTO responses (run_id, slide_id, participant_id, payload) VALUES (?, ?, ?, ?)', [
          runId,
          cmd.slideId,
          id,
          JSON.stringify({ tag: cmd.tag }),
        ]);
      }
      if (current.length > 0) {
        const people = await loadPeople(db, runId, cmd.slideId);
        const tags = new Map(people.map((p) => [p.id, p.tag]));
        teams[key] = fillTeams(current, [{ id, tag: cmd.tag }], (pid) => tags.get(pid) ?? null, Math.random, next.teamPools?.[key]);
      }
      break;
    }
  }
  next.teams = teams;
  return next;
}

/** Stand der aktuellen „Gruppen bilden“-Folie für Beamer (ohne IDs) und Steuerpult (mit IDs). */
export function teamsView(snap: Snapshot, withIds: boolean): TeamsView | null {
  const slide = snap.current;
  if (slide?.type !== 'teams') return null;
  const tags = snap.teamTags;
  const member = (id: number): TeamMember => ({ ...(withIds && { id }), name: snap.names.get(id)!, tag: tags.get(id) ?? null });
  const assigned = snap.run.state.teams?.[slide.id] ?? [];
  const inTeam = new Set(assigned.flat());
  const byName = (a: TeamMember, b: TeamMember) => a.name.localeCompare(b.name, 'de');
  return {
    groups: assigned.map((ids, i) => ({
      name: teamName(i),
      members: ids
        .filter((id) => snap.names.has(id))
        .map(member)
        .sort(byName),
    })),
    unassigned: [...snap.names.keys()]
      .filter((id) => !inTeam.has(id))
      .map(member)
      .sort(byName),
    unnamed: Math.max(0, snap.participantTotal - snap.names.size),
  };
}

/**
 * Aufgaben-Folie: Gruppen der letzten Einteilung davor, jede mit ihrer Aufgabe (reihum).
 * Ohne Einteilung `null` – dann gilt die Aufgabe für alle.
 */
export function taskGroupsView(snap: Snapshot, host = true): TaskGroupView[] | null {
  const slide = snap.current;
  if (slide?.type !== 'tasks' || !usesGroups(slide.config)) return null;
  const assignment = assignmentAt(snap.slides, snap.index, snap.run.state.teams);
  if (!assignment) return null;
  const done = finishedIds(slide.config, snap.responses);
  const checkedAt = new Map(snap.responses.map((r) => [r.participantId, r.at]));
  const named = (ids: number[]) =>
    namedIds(snap, ids)
      .map((id) => ({ name: snap.names.get(id)!, at: checkedAt.get(id) }))
      .sort(latestFirst)
      .map((p) => p.name);
  const step = currentTaskStep(slide.id, snap.run.state.countdown, snap.now)?.index ?? 0;
  const roles = slide.config.roles ?? [];
  return assignment.teams.map((ids, i) => {
    const place = groupPlace(slide.config, i);
    const people = namedIds(snap, ids)
      .map((id) => ({ id, name: snap.names.get(id)! }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));
    const byId = host && roles.length > 0 ? taskRoles(roles, namedIds(snap, ids), roleSeed(slide.id, i)) : null;
    return {
      name: teamName(i),
      members: people.map((p) => p.name),
      task: groupTask(slide.config, i, step),
      finished: ids.filter((id) => done.has(id)).length,
      finishedNames: named(ids.filter((id) => done.has(id))),
      index: i,
      // Beamer: Räume ja, Links nicht (sinnlos auf der Leinwand, und Zugangsdaten gehören nicht an die Wand)
      place: place !== null && (host || !/https?:\/\//i.test(place)) ? place : null,
      ...(byId && { memberRoles: people.map((p) => byId.get(p.id) ?? []) }),
    };
  });
}

/** Mitglieder mit Namen – nur sie bekommen Rollen */
const namedIds = (snap: Snapshot, ids: readonly number[]) => ids.filter((id) => snap.names.has(id));

/**
 * Aufgaben-Folie: eigener Treffpunkt und Rollen der eigenen Gruppe für ein Handy. Treffpunkte
 * und Rollen anderer Gruppen erfährt es nie. `null` ohne Gruppen oder ohne eigene Gruppe.
 */
export function participantTaskTeam(snap: Snapshot, participantId: number): TaskTeamView | null {
  const slide = snap.current;
  if (slide?.type !== 'tasks' || !usesGroups(slide.config)) return null;
  const assignment = assignmentAt(snap.slides, snap.index, snap.run.state.teams);
  const index = teamIndexOf(assignment, participantId);
  if (assignment === null || index === null) return null;
  const ids = namedIds(snap, assignment.teams[index]!);
  const roles = taskRoles(slide.config.roles ?? [], ids, roleSeed(slide.id, index));
  return {
    place: groupPlace(slide.config, index),
    roles: roles.get(participantId) ?? [],
    members: ids
      .filter((id) => id !== participantId)
      .map((id) => ({ name: snap.names.get(id)!, roles: roles.get(id) ?? [] }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de')),
  };
}

/**
 * Eigene Gruppe einer Person: aus der letzten Einteilung bis zur aktuellen Folie
 * (in Folienreihenfolge). So gelten Paare aus Schritt 2, bis eine spätere Folie
 * neu einteilt – auch wenn danach zurückgeblättert wird, zählt die Position.
 */
export function participantTeam(snap: Snapshot, participantId: number): ParticipantTeam | null {
  const teams = snap.run.state.teams;
  if (!teams || snap.index < 0) return null;
  for (let i = snap.index; i >= 0; i--) {
    const slide = snap.slides[i]!;
    if (slide.type !== 'teams') continue;
    const assigned = teams[slide.id];
    if (!assigned?.length) continue;
    const index = assigned.findIndex((t) => t.includes(participantId));
    if (index < 0) return null;
    return {
      slideId: slide.id,
      index,
      name: teamName(index),
      members: assigned[index]!.filter((id) => id !== participantId && snap.names.has(id)).map((id) => snap.names.get(id)!),
    };
  }
  return null;
}
