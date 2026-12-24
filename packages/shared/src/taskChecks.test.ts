import { describe, expect, it } from 'vitest';
import { validateResponse } from './responses.ts';
import { parseConfig, type SlideConfigs } from './slides.ts';
import {
  groupChecks,
  groupTaskOpen,
  groupTaskProgress,
  isCheckable,
  setTaskHelp,
  taskCheckUpdates,
  taskDoneByGroup,
  taskHelpKey,
  taskHelpList,
} from './taskChecks.ts';

const config = (extra: Record<string, unknown> = {}): SlideConfigs['tasks'] =>
  parseConfig('tasks', {
    steps: [
      { label: 'Lesen', minutes: 5 },
      { label: 'Austauschen', minutes: 10 },
      { label: 'Festhalten', minutes: 0 },
    ],
    ...extra,
  }) as SlideConfigs['tasks'];

/** Ältere Folie aus der Datenbank: Configs kommen ungeparst, neue Felder fehlen */
const legacy = () => {
  const { checkable: _c, doneBy: _d, ...rest } = config();
  return rest as unknown as SlideConfigs['tasks'];
};

const rows = (entries: Record<number, number[]>) =>
  Object.entries(entries).map(([id, done]) => ({ participantId: Number(id), payload: { done } }));

describe('Abhaken abschaltbar', () => {
  it('ist ohne Angabe an (ältere Folien)', () => {
    expect(isCheckable(legacy())).toBe(true);
    expect(isCheckable(config({ checkable: false }))).toBe(false);
  });

  it('nimmt bei „nur anzeigen“ keine Haken an – auch nicht das Abwählen', () => {
    const c = config({ checkable: false });
    expect(validateResponse('tasks', c, { done: [0] }).ok).toBe(false);
    expect(validateResponse('tasks', c, { done: [] }).ok).toBe(false);
    expect(validateResponse('tasks', legacy(), { done: [0] }).ok).toBe(true);
  });
});

describe('Fertig je Gruppe – nur mit Gruppen und Einteilung', () => {
  const assignment = { slideId: 1, teams: [[1, 2]] };

  it('gilt nur, wenn die Folie Gruppen nutzt, es so eingestellt ist und eine Einteilung besteht', () => {
    expect(taskDoneByGroup(config({ doneBy: 'group' }), assignment)).toBe(true);
    expect(taskDoneByGroup(config({ doneBy: 'group' }), null)).toBe(false);
    expect(taskDoneByGroup(config({ doneBy: 'group', groups: false }), assignment)).toBe(false);
    expect(taskDoneByGroup(config({ doneBy: 'person' }), assignment)).toBe(false);
    expect(taskDoneByGroup(legacy(), assignment)).toBe(false);
  });
});

describe('Gemeinsamer Stand einer Gruppe', () => {
  const c = config({ doneBy: 'group' });

  it('eine Unteraufgabe ist erledigt, sobald ein Mitglied sie abgehakt hat', () => {
    expect(groupChecks(c, [1, 2, 3], rows({ 1: [0], 2: [2], 9: [1] }))).toEqual([0, 2]);
  });

  it('ignoriert Haken auf gelöschten Unteraufgaben und Unsinn in der Antwort', () => {
    const r = [...rows({ 1: [0, 5] }), { participantId: 2, payload: { done: 'x' } }, { participantId: 3, payload: null }];
    expect(groupChecks(c, [1, 2, 3], r)).toEqual([0]);
  });

  it('B hebt einen Haken auf, den A gesetzt hat – bei allen, die ihn haben', () => {
    const updates = taskCheckUpdates(c, rows({ 1: [0, 1], 2: [1], 3: [2] }), 2, [1, 2, 3], 1, false);
    expect(updates.sort((a, b) => a.participantId - b.participantId)).toEqual([
      { participantId: 1, done: [0] },
      { participantId: 2, done: [] },
    ]);
  });

  it('A und B haken gleichzeitig Verschiedenes ab: keiner überschreibt den anderen', () => {
    // Jeder Klick ist eine Änderung an einer Unteraufgabe, nicht der ganze Stand
    let state = rows({});
    for (const [actor, step] of [
      [1, 0],
      [2, 1],
    ] as const) {
      for (const u of taskCheckUpdates(c, state, actor, [1, 2], step, true)) {
        state = [
          ...state.filter((r) => r.participantId !== u.participantId),
          { participantId: u.participantId, payload: { done: u.done } },
        ];
      }
    }
    expect(groupChecks(c, [1, 2], state)).toEqual([0, 1]);
  });

  it('schreibt nichts, wenn sich nichts ändert', () => {
    expect(taskCheckUpdates(c, rows({ 1: [0] }), 1, [1, 2], 0, true)).toEqual([]);
    expect(taskCheckUpdates(c, rows({ 1: [0] }), 2, [1, 2], 1, false)).toEqual([]);
  });

  it('abhaken, was ein anderes Mitglied schon hat, ändert nichts am Stand', () => {
    const updates = taskCheckUpdates(c, rows({ 1: [0] }), 2, [1, 2], 0, true);
    expect(
      groupChecks(c, [1, 2], [...rows({ 1: [0] }), ...updates.map((u) => ({ participantId: u.participantId, payload: { done: u.done } }))]),
    ).toEqual([0]);
  });

  it('ohne Gruppe zählt nur der eigene Stand', () => {
    expect(taskCheckUpdates(c, rows({ 1: [0], 2: [1] }), 2, null, 1, false)).toEqual([{ participantId: 2, done: [] }]);
    expect(taskCheckUpdates(c, rows({ 1: [0] }), 2, null, 2, true)).toEqual([{ participantId: 2, done: [2] }]);
  });

  it('lehnt unbekannte Unteraufgaben ab', () => {
    expect(() => taskCheckUpdates(c, [], 1, null, 3, true)).toThrow();
    expect(() => taskCheckUpdates(c, [], 1, null, -1, true)).toThrow();
  });

  it('nach einer neuen Einteilung zählt der Stand der jetzigen Mitglieder', () => {
    const r = rows({ 1: [0, 1, 2], 2: [], 3: [1] });
    expect(groupChecks(c, [2, 3], r)).toEqual([1]);
  });
});

describe('Fortschritt je Gruppe (Beamer und Steuerpult)', () => {
  const c = config({ doneBy: 'group' });
  const names = new Map([
    [1, 'Anna'],
    [2, 'Ben'],
    [3, 'Cem'],
    [4, 'Dora'],
    [5, 'Emil'],
  ]);
  const teams = [[1, 2], [3], [4]];

  it('fertig ist eine Gruppe, wenn alle Unteraufgaben bei irgendwem abgehakt sind', () => {
    const p = groupTaskProgress(c, teams, rows({ 1: [0, 1], 2: [2], 3: [0] }), names);
    expect(p.finished).toEqual(['Gruppe 1']);
    expect(p.working).toBe(1);
    // Je Unteraufgabe: Gruppen, nicht Personen
    expect(p.steps).toEqual([2, 1, 1]);
    expect(p.finishedUnnamed).toBe(0);
  });

  it('zuletzt fertige Gruppe vorn: es zählt der letzte Haken irgendeines Mitglieds', () => {
    const p = groupTaskProgress(
      c,
      [[3], [1, 2]],
      [
        { participantId: 1, payload: { done: [0, 1] }, at: 1000 },
        { participantId: 2, payload: { done: [2] }, at: 5000 },
        { participantId: 3, payload: { done: [0, 1, 2] }, at: 3000 },
      ],
      names,
    );
    expect(p.finished).toEqual(['Gruppe 2', 'Gruppe 1']);
  });

  it('wer keiner Gruppe angehört, zählt für sich', () => {
    const p = groupTaskProgress(c, teams, rows({ 5: [0, 1, 2], 9: [0, 1, 2] }), names);
    expect(p.finished).toEqual(['Emil']);
    expect(p.finishedUnnamed).toBe(1);
  });

  it('offen sind Gruppen statt Personen – auch Gruppen ganz ohne Haken; wer weiter ist, zuerst', () => {
    const open = groupTaskOpen(c, teams, rows({ 1: [0, 1], 2: [2], 3: [0] }), names);
    expect(open).toEqual([
      { name: 'Gruppe 2', done: 1 },
      { name: 'Gruppe 3', done: 0 },
      { name: 'Emil', done: 0 },
    ]);
  });
});

describe('„Wir brauchen Hilfe“', () => {
  it('mit Gruppe je Gruppe, sonst je Person', () => {
    expect(taskHelpKey(1, 7)).toBe('g1');
    expect(taskHelpKey(null, 7)).toBe('p7');
  });

  it('setzen und zurücknehmen; erneutes Setzen behält den ersten Zeitpunkt', () => {
    let store = setTaskHelp(undefined, 4, 'g1', true, 100);
    store = setTaskHelp(store, 4, 'g1', true, 200);
    expect(store['4']).toEqual({ g1: 100 });
    store = setTaskHelp(store, 4, 'p7', true, 300);
    store = setTaskHelp(store, 4, 'g1', false, 400);
    expect(store['4']).toEqual({ p7: 300 });
    store = setTaskHelp(store, 4, 'p7', false, 500);
    expect(store['4']).toBeUndefined();
  });

  it('Liste fürs Steuerpult: wer zuerst gerufen hat, zuerst; verschwundene Gruppen fallen weg', () => {
    const names = new Map([[7, 'Anna']]);
    expect(taskHelpList({ g1: 300, p7: 100, p8: 200, g5: 50 }, 2, names)).toEqual([
      { key: 'p7', label: 'Anna', since: 100 },
      { key: 'p8', label: 'ohne Namen', since: 200 },
      { key: 'g1', label: 'Gruppe 2', since: 300 },
    ]);
    expect(taskHelpList(undefined, 2, names)).toEqual([]);
  });
});
