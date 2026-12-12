import { describe, expect, it } from 'vitest';
import { taskSummary, type TaskSummaryConfig } from '@slides/shared';
import { publicProtocol } from './protocol.ts';

type Data = Parameters<typeof publicProtocol>[0];

const ASSET = 'A'.repeat(32);
const FILE = 'F'.repeat(32);

const taskConfig = {
  title: 'Fallarbeit',
  body: '',
  steps: [{ label: 'Lesen', minutes: 5 }],
  groupTasks: ['Fall A'],
  places: ['Raum 2'],
  files: [{ id: FILE, name: 'Fall.pdf', size: 10 }],
  links: [{ label: 'Board', url: 'https://firma.sharepoint.com/s/geheim' }],
  targets: [{ key: `f:${FILE}`, group: 0, step: null }],
} as TaskSummaryConfig;

function run(): Data {
  const base = { note: null, results: null, responses: 0, posts: [], sentence: null, quiz: null, board: null, teams: null };
  return {
    id: 7,
    presentationId: 3,
    title: 'Workshop',
    startedAt: new Date('2026-03-01T09:00:00Z'),
    endedAt: new Date('2026-03-01T11:00:00Z'),
    participants: 2,
    brand: null,
    protocol: { url: '/p/geheim', names: true, slides: true },
    slides: [
      {
        ...base,
        id: 41,
        type: 'image',
        typeLabel: 'Folie',
        headline: 'Einstieg',
        config: {
          asset: ASSET,
          width: 1920,
          height: 1080,
          title: 'Einstieg',
          builds: { enabled: true, steps: 1, regions: [] },
        },
      },
      {
        ...base,
        id: 42,
        type: 'qa',
        typeLabel: 'Q&A',
        headline: 'Fragen?',
        config: { question: 'Fragen?' },
        responses: 2,
        posts: [
          { id: 900, authorName: 'Anna', text: 'Wann geht es weiter?', column: null, status: 'visible', votes: 1 },
          { id: 901, authorName: 'Ben', text: 'ausgeblendet', column: null, status: 'hidden', votes: 0 },
        ],
      },
      {
        ...base,
        id: 43,
        type: 'tasks',
        typeLabel: 'Aufgabe',
        headline: 'Fallarbeit',
        config: taskConfig,
        responses: 1,
        tasks: taskSummary(
          taskConfig,
          [[1, 2]],
          [{ participantId: 1, payload: { done: [0] } }],
          new Map([
            [1, 'Carla'],
            [2, 'Dirk'],
          ]),
        ),
      },
    ],
  } as unknown as Data;
}

describe('geteiltes Fotoprotokoll', () => {
  it('gibt ohne „Folien mitteilen“ keine Bildkennung heraus', () => {
    const data = publicProtocol(run(), true, false);
    expect(data.withSlides).toBe(false);
    expect(data.slides[0]!.config).toEqual({ title: 'Einstieg' });
    expect(JSON.stringify(data)).not.toContain(ASSET);
  });

  it('gibt mit „Folien mitteilen“ das Folienbild mit, aber keine Animationen', () => {
    const data = publicProtocol(run(), true, true);
    expect(data.withSlides).toBe(true);
    expect(data.slides[0]!.config).toEqual({ asset: ASSET, width: 1920, height: 1080, title: 'Einstieg' });
  });

  it('nummeriert neu und lässt interne IDs, Link und Ausgeblendetes weg', () => {
    const data = publicProtocol(run(), false, true);
    expect(data.slides.map((s) => s.id)).toEqual([1, 2, 3]);
    expect(data.slides[1]!.posts).toEqual([
      { id: 1, authorName: null, text: 'Wann geht es weiter?', column: null, status: 'visible', votes: 1 },
    ]);
    const text = JSON.stringify(data);
    for (const leak of ['"presentationId"', '/p/geheim', '"notes"', '"quiz"']) expect(text).not.toContain(leak);
  });

  it('Aufgabe ohne Datei-Kennungen und Link-Adressen, auch nicht über Unterlagen je Gruppe', () => {
    const text = JSON.stringify(publicProtocol(run(), true, true));
    expect(text).not.toContain(FILE);
    expect(text).not.toContain('sharepoint');
    expect(text).toContain('Fall.pdf');
    expect(text).toContain('Raum 2');
  });

  it('Aufgabe: Treffpunkt mit Teams-/Zoom-Link geht nicht hinaus, Räume bleiben', () => {
    const data = run();
    const tasks = data.slides[2]!.tasks!;
    data.slides[2]!.tasks = {
      ...tasks,
      groups: [...tasks.groups!, { ...tasks.groups![0]!, name: 'Gruppe 2', place: 'Online: https://teams.example/meet/geheim' }],
    };
    const text = JSON.stringify(publicProtocol(data, true, false));
    expect(text).not.toContain('teams.example');
    expect(text).toContain('Raum 2');
  });

  it('Aufgabe mit „Namen weglassen“: keine Namen, Zahlen bleiben', () => {
    const data = publicProtocol(run(), false, false);
    const text = JSON.stringify(data);
    for (const name of ['Carla', 'Dirk']) expect(text).not.toContain(name);
    expect(data.slides[2]!.tasks).toMatchObject({ finishedUnnamed: 1, groups: [{ size: 2, finished: 1 }] });
  });
});
