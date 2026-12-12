import { describe, expect, it } from 'vitest';
import { anonymousTaskSummary, taskStations, taskSummary, type TaskSummaryConfig } from './taskSummary.ts';

/**
 * Aufgaben-Folie in Archiv, Fotoprotokoll und Freigabe. Configs kommen ungeparst aus der
 * Datenbank – ältere Folien haben `groups`, `rotate`, `places`, `checkable`, `targets` nicht.
 */

const FILE_ID = 'f'.repeat(32);
const SECRET_URL = 'https://firma.sharepoint.com/s/geheim';

/** Stand vor Rollen, Rotation und Treffpunkten – so liegt eine ältere Folie in der Datenbank */
const old = (): TaskSummaryConfig =>
  ({
    title: 'Gruppenarbeit',
    body: 'Fall lesen und Lösung skizzieren',
    steps: [
      { label: 'Lesen', minutes: 5 },
      { label: 'Austauschen', minutes: 10 },
      { label: 'Festhalten', minutes: 0 },
    ],
    groupTasks: ['Fall A', 'Fall B'],
    files: [],
    links: [],
  }) as unknown as TaskSummaryConfig;

const names = new Map([
  [1, 'Anna'],
  [2, 'Ben'],
  [3, 'Cem'],
  [4, 'Dana'],
]);
// 5 hat keinen Namen
const assignment = [
  [2, 1, 5],
  [3, 4],
];
const rows = [
  { participantId: 1, payload: { done: [0, 1, 2] } },
  { participantId: 2, payload: { done: [0] } },
  { participantId: 5, payload: { done: [0, 1, 2] } },
  { participantId: 3, payload: { done: [0, 1] } },
];

describe('Aufgaben-Folie im Protokoll', () => {
  it('liest ältere Folien ohne die neuen Felder: Gruppen und Abhaken sind an', () => {
    const s = taskSummary(old(), assignment, rows, names);
    expect(s.checkable).toBe(true);
    expect(s.steps.map((x) => x.done)).toEqual([4, 3, 2]);
    expect(s.groups?.map((g) => g.tasks)).toEqual([['Fall A'], ['Fall B']]);
    expect(s.groups?.every((g) => g.place === null)).toBe(true);
  });

  it('behält Minuten 0 (ohne feste Zeit) an der Unteraufgabe', () => {
    expect(taskSummary(old(), null, [], names).steps[2]).toMatchObject({ label: 'Festhalten', minutes: 0 });
  });

  it('Mitglieder nur mit Namen, alphabetisch; Fertige zählen auch ohne Namen in ihrer Gruppe', () => {
    const s = taskSummary(old(), assignment, rows, names);
    expect(s.groups![0]).toMatchObject({ name: 'Gruppe 1', members: ['Anna', 'Ben'], finished: 2 });
    expect(s.groups![1]).toMatchObject({ name: 'Gruppe 2', members: ['Cem', 'Dana'], finished: 0 });
    expect(s.finished).toEqual(['Anna']);
    expect(s.finishedUnnamed).toBe(1);
  });

  it('ohne Einteilung davor keine Gruppen', () => {
    expect(taskSummary(old(), null, rows, names).groups).toBeNull();
  });

  it('Einzelarbeit (`groups: false`) zeigt keine Gruppen, auch wenn davor eingeteilt wurde', () => {
    expect(taskSummary({ ...old(), groups: false }, assignment, rows, names).groups).toBeNull();
  });

  it('ohne Abhaken kein Fortschritt – auch nicht aus übrig gebliebenen Antworten', () => {
    const s = taskSummary({ ...old(), checkable: false }, assignment, rows, names);
    expect(s.checkable).toBe(false);
    expect(s.steps.every((x) => x.done === null)).toBe(true);
    expect(s.finished).toEqual([]);
    expect(s.finishedUnnamed).toBe(0);
    expect(s.groups?.every((g) => g.finished === 0)).toBe(true);
  });

  it('Treffpunkte reihum wie die Aufgaben, nur als Text', () => {
    const s = taskSummary({ ...old(), places: ['Raum 1', 'https://teams.example/raum'] }, [[1], [2], [3]], [], names);
    expect(s.groups?.map((g) => g.place)).toEqual(['Raum 1', 'https://teams.example/raum', 'Raum 1']);
  });

  it('Unterlagen nur mit Dateinamen und Link-Bezeichnungen – keine Kennungen, keine Adressen', () => {
    const s = taskSummary(
      {
        ...old(),
        files: [{ id: FILE_ID, name: 'Fall.pdf', size: 100 }],
        links: [{ label: 'Board', url: SECRET_URL }],
        targets: [{ key: `f:${FILE_ID}`, group: 0, step: null }],
      } as TaskSummaryConfig,
      assignment,
      rows,
      names,
    );
    expect(s.materials).toEqual(['Fall.pdf', 'Board']);
    const json = JSON.stringify(s);
    expect(json).not.toContain(FILE_ID);
    expect(json).not.toContain('sharepoint');
  });
});

describe('Stationen (rotate)', () => {
  const rotating = { ...old(), rotate: true, groupTasks: ['A', 'B', 'C'] };

  it('jede Gruppe beginnt an ihrer Station und wechselt mit jeder Unteraufgabe weiter', () => {
    expect(taskStations(rotating, 0)).toEqual(['A', 'B', 'C']);
    expect(taskStations(rotating, 1)).toEqual(['B', 'C', 'A']);
    expect(taskStations(rotating, 4)).toEqual(['B', 'C', 'A']);
  });

  it('ohne Rotation genau eine Aufgabe je Gruppe, ohne Gruppenaufgaben keine', () => {
    expect(taskStations(old(), 1)).toEqual(['Fall B']);
    expect(taskStations({ ...old(), groupTasks: [] }, 0)).toEqual([]);
    expect(taskStations({ ...rotating, groupTasks: [] }, 0)).toEqual([]);
  });
});

describe('Protokoll ohne Namen', () => {
  it('enthält keinen Namen, behält aber alle Zahlen', () => {
    const full = taskSummary(old(), assignment, rows, names);
    const anon = anonymousTaskSummary(full);
    const json = JSON.stringify(anon);
    for (const name of names.values()) expect(json).not.toContain(name);
    expect(anon.finishedUnnamed).toBe(2);
    expect(anon.groups?.map((g) => g.size)).toEqual([2, 2]);
    expect(anon.groups?.map((g) => g.finished)).toEqual([2, 0]);
    expect(anon.steps).toEqual(full.steps);
  });
});
