import { DEFAULT_REJOIN_HINT, downloadItemKey, initialRunState, parseConfig, scheduleCountdown, taskSchedule, type RunState, type Slide } from '@slides/shared';
import { describe, expect, it } from 'vitest';
import { withFileIds } from './files.ts';
import { publicSlideConfig } from './protocol.ts';
import type { Snapshot } from './snapshot.ts';
import { displayView, hostView, participantView } from './views.ts';

/**
 * Aufgaben-Folie mit zwei Gruppen: Unterlagen, Treffpunkte und Rollen der einen Gruppe dürfen
 * die andere Gruppe und den Beamer nie erreichen – auch nicht als Kennung in der Folie.
 */
const FILE_A = 'a'.repeat(32);
const FILE_B = 'b'.repeat(32);
const FILE_LATER = 'c'.repeat(32);
const ZOOM_A = 'https://zoom.us/j/111?pwd=gruppeA';
const ROOM_B = 'Raum 2.04';
const now = 5_000_000;

const tasksSlide: Slide = {
  id: 3,
  type: 'tasks',
  position: 2,
  config: parseConfig('tasks', {
    title: 'Fallarbeit',
    steps: [
      { label: 'Lesen', minutes: 10 },
      { label: 'Lösung', minutes: 10 },
    ],
    groupTasks: ['Fall A', 'Fall B'],
    roles: ['Moderation', 'Zeit', 'Protokoll'],
    places: [ZOOM_A, ROOM_B],
    files: [
      { id: FILE_A, name: 'Fall A.pdf', size: 1 },
      { id: FILE_B, name: 'Fall B.pdf', size: 1 },
      { id: FILE_LATER, name: 'Musterlösung.pdf', size: 1 },
    ],
    targets: [
      { key: `f:${FILE_A}`, group: 0, step: null },
      { key: `f:${FILE_B}`, group: 1, step: null },
      { key: `f:${FILE_LATER}`, group: 1, step: 1 },
    ],
  }),
};
const slides: Slide[] = [
  { id: 1, type: 'teams', position: 0, config: parseConfig('teams', {}) },
  tasksSlide,
  { id: 4, type: 'content', position: 3, config: parseConfig('content', {}) },
];
// Gruppe A: 10, 11 (12 ohne Namen), Gruppe B: 20, 21
const names = new Map([
  [10, 'Anna'],
  [11, 'Ben'],
  [20, 'Cem'],
  [21, 'Dora'],
]);

function snap(state: Partial<RunState> = {}, at = now, list: Slide[] = slides): Snapshot {
  const runState: RunState = {
    ...initialRunState(3),
    teams: {
      '1': [
        [10, 11, 12],
        [20, 21],
      ],
    },
    downloads: [3],
    ...state,
  };
  const index = list.findIndex((s) => s.id === runState.slideId);
  return {
    run: {
      id: 1,
      presentationId: 1,
      title: 'Test',
      code: 'ABC123',
      displayToken: 'x',
      ended: false,
      state: runState,
      brand: null,
      startedAt: 0,
      handoutToken: null,
      shareSlides: true,
      rejoinHint: DEFAULT_REJOIN_HINT,
      anonymous: false,
      targetMinutes: null,
      rehearsal: false,
      fakeParticipants: 0,
    },
    slides: list,
    notes: '',
    schedule: new Map(),
    current: list[index] ?? null,
    index,
    responses: [],
    posts: [],
    board: null,
    parking: [],
    recall: null,
    votes: new Map(),
    names,
    fakeIds: new Set(),
    downloadRows: [],
    participantTotal: 5,
    teamTags: new Map(),
    leaderboard: [],
    counts: new Map(),
    now: at,
  };
}

const countdown = scheduleCountdown(taskSchedule(tasksSlide.config as never, undefined), now, 3)!;
const LATER = now + 11 * 60_000;

describe('Aufgaben-Folie: Gruppen sehen nur das Eigene', () => {
  it('Handy aus Gruppe B: weder Datei-Kennung noch Treffpunkt von Gruppe A – vor und nach Unteraufgabe 2', () => {
    for (const s of [snap(), snap({ countdown }, LATER), snap({ slideId: 4 })]) {
      const json = JSON.stringify(participantView(s, 20));
      expect(json).not.toContain(FILE_A);
      expect(json).not.toContain('Fall A.pdf');
      expect(json).not.toContain(ZOOM_A);
      expect(json).not.toContain('gruppeA');
    }
  });

  it('Handy aus Gruppe B: eigene Unterlage sofort, Schritt-Unterlage erst ab Unteraufgabe 2', () => {
    expect(JSON.stringify(participantView(snap(), 20))).toContain(FILE_B);
    expect(JSON.stringify(participantView(snap(), 20))).not.toContain(FILE_LATER);
    expect(JSON.stringify(participantView(snap({ countdown }, now), 20))).not.toContain(FILE_LATER);
    expect(JSON.stringify(participantView(snap({ countdown }, LATER), 20))).toContain(FILE_LATER);
    // Nach der Folie bleibt sie in der Kopfzeile
    expect(JSON.stringify(participantView(snap({ slideId: 4 }), 20).downloads)).toContain(FILE_LATER);
  });

  it('Handy aus Gruppe A: eigener Treffpunkt als Link, Rollen der eigenen Gruppe; Person ohne Namen hat keine Rolle', () => {
    const view = participantView(snap(), 10);
    expect(view.taskTeam?.place).toBe(ZOOM_A);
    expect(view.taskTeam?.members.map((m) => m.name)).toEqual(['Ben']);
    const all = [...view.taskTeam!.roles, ...view.taskTeam!.members.flatMap((m) => m.roles)].sort();
    expect(all).toEqual(['Moderation', 'Protokoll', 'Zeit']);
    expect(participantView(snap(), 12).taskTeam?.roles).toEqual([]);
  });

  it('Person ohne Gruppe: keine Gruppen-Unterlagen, kein Treffpunkt', () => {
    const json = JSON.stringify(participantView(snap(), 99));
    expect(json).not.toContain(FILE_A);
    expect(json).not.toContain(FILE_B);
    expect(json).not.toContain(ZOOM_A);
    expect(participantView(snap(), 99).taskTeam).toBeNull();
  });

  it('Beamer: keine Kennungen, keine Links, aber Räume je Gruppe', () => {
    const view = displayView(snap({ countdown }, LATER), 5);
    const json = JSON.stringify(view);
    for (const secret of [FILE_A, FILE_B, FILE_LATER, ZOOM_A]) expect(json).not.toContain(secret);
    expect(view.taskGroups?.map((g) => g.place)).toEqual([null, ROOM_B]);
    expect(view.taskGroups?.some((g) => g.memberRoles)).toBe(false);
  });

  it('Beamer: auch Text mit eingebettetem Link bleibt weg', () => {
    const mixed = { ...tasksSlide, config: { ...tasksSlide.config, places: ['Zoom: https://zoom.us/j/9?pwd=x', ROOM_B] } } as Slide;
    const view = displayView(snap({}, now, [slides[0]!, mixed, slides[2]!]), 5);
    expect(JSON.stringify(view)).not.toContain('zoom.us');
    expect(view.taskGroups?.map((g) => g.place)).toEqual([null, ROOM_B]);
  });

  it('Steuerpult: Treffpunkte vollständig, Rollen je Mitglied', () => {
    const view = hostView(snap(), 5);
    expect(view.taskGroups?.map((g) => g.place)).toEqual([ZOOM_A, ROOM_B]);
    expect(view.taskGroups?.[0]?.memberRoles?.flat().sort()).toEqual(['Moderation', 'Protokoll', 'Zeit']);
    expect(view.downloads[0]?.items.map((i) => [i.group, i.step])).toEqual([
      [0, null],
      [1, null],
      [1, 1],
    ]);
  });

  it('geteiltes Fotoprotokoll: Namen der Unterlagen, aber keine Ziele, Kennungen oder Treffpunkte', () => {
    const json = JSON.stringify(publicSlideConfig(tasksSlide, true));
    for (const secret of [FILE_A, FILE_B, FILE_LATER, ZOOM_A, ROOM_B]) expect(json).not.toContain(secret);
    expect(json).toContain('Musterlösung.pdf');
  });

  it('Kopie/Import: Ziele folgen den neuen Dateikennungen – sonst gälten Gruppen-Unterlagen für alle', () => {
    const fresh = new Map([
      [FILE_A, 'x'.repeat(32)],
      [FILE_B, 'y'.repeat(32)],
    ]);
    const copied = withFileIds(tasksSlide.config as Record<string, unknown>, (id) => fresh.get(id)) as { targets: { key: string }[] };
    expect(copied.targets.map((t) => t.key)).toEqual([downloadItemKey({ id: 'x'.repeat(32) }), downloadItemKey({ id: 'y'.repeat(32) })]);
  });
});
