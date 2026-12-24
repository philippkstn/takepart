import { describe, expect, it } from 'vitest';
import { publicDownloadConfig, releaseOnShow, releasedDownloads } from './downloads.ts';
import { extendCountdown, scheduleCountdown, skipPhase } from './schedule.ts';
import { parseConfig, type Slide } from './slides.ts';
import { initialRunState } from './state.ts';
import { currentTaskStep, groupTask, taskOpen, taskProgress, taskSchedule } from './tasks.ts';
import { validateResponse } from './responses.ts';

const fid = (c: string) => c.repeat(32);
const tasks = (id: number, extra: Record<string, unknown> = {}): Slide => ({
  id,
  type: 'tasks',
  position: id,
  config: parseConfig('tasks', {
    title: 'Gruppenarbeit',
    steps: [
      { label: 'Allein lesen', minutes: 5 },
      { label: 'Austauschen', minutes: 10 },
      { label: 'Ergebnis festhalten', minutes: 5 },
    ],
    ...extra,
  }),
});
const config = (slide: Slide) => (slide as Extract<Slide, { type: 'tasks' }>).config;

describe('Unterlagen der Aufgaben-Folie', () => {
  const withFiles = tasks(1, {
    files: [{ id: fid('a'), name: 'Fallbeispiel.pdf', size: 900 }],
    links: [{ label: 'Board', url: 'https://firma.sharepoint.com/s/geheim' }],
  });

  it('Kennungen und Link-Adressen erreichen Beamer und Handys nicht über die Folie', () => {
    const pub = JSON.stringify(publicDownloadConfig(config(withFiles)));
    expect(pub).not.toContain(fid('a'));
    expect(pub).not.toContain('geheim');
    expect(pub).toContain('Fallbeispiel.pdf');
    // Der Rest der Aufgabe bleibt erhalten
    expect(pub).toContain('Austauschen');
  });

  it('erscheinen nach der Freigabe unter „Dateien“', () => {
    expect(releasedDownloads([withFiles], [1])).toEqual([
      expect.objectContaining({ slideId: 1, title: 'Gruppenarbeit', files: [expect.objectContaining({ name: 'Fallbeispiel.pdf' })] }),
    ]);
    expect(releasedDownloads([withFiles], [])).toEqual([]);
  });

  it('werden beim Erreichen freigegeben, wenn die Folie das verlangt', () => {
    const state = initialRunState(1);
    releaseOnShow(state, tasks(1, { releaseOnShow: true, files: [{ id: fid('b'), name: 'a.pdf', size: 1 }] }));
    expect(state.downloads).toEqual([1]);
    const other = initialRunState(1);
    releaseOnShow(other, withFiles);
    expect(other.downloads ?? []).toEqual([]);
  });
});

describe('taskSchedule – Unteraufgaben sind die Phasen', () => {
  it('leitet die Phasen aus den Unteraufgaben ab und ignoriert gespeicherte Phasen', () => {
    const s = taskSchedule(config(tasks(1)), { plannedMinutes: 30, phases: [{ label: 'Alt', minutes: 99 }], autoCountdown: true });
    expect(s.phases).toEqual([
      { label: 'Allein lesen', minutes: 5 },
      { label: 'Austauschen', minutes: 10 },
      { label: 'Ergebnis festhalten', minutes: 5 },
    ]);
    expect(s.autoCountdown).toBe(true);
  });

  it('kürzt lange Unteraufgaben auf die erlaubte Länge eines Phasennamens', () => {
    const long = 'x'.repeat(110);
    const s = taskSchedule(config(tasks(1, { steps: [{ label: long, minutes: 3 }] })), undefined);
    expect(s.phases[0]!.label.length).toBeLessThanOrEqual(60);
    expect(s.autoCountdown).toBe(false);
  });

  it('lehnt mehr Unteraufgaben ab, als ein Countdown Phasen haben darf', () => {
    const steps = Array.from({ length: 9 }, (_, i) => ({ label: `Schritt ${i}`, minutes: 1 }));
    expect(() => parseConfig('tasks', { steps })).toThrow();
    expect(() => parseConfig('tasks', { steps: [] })).toThrow();
    expect(() =>
      parseConfig('tasks', {
        steps: [
          { label: 'a', minutes: 120 },
          { label: 'b', minutes: 121 },
        ],
      }),
    ).toThrow();
  });
});

describe('currentTaskStep – Hervorhebung nur durch den Countdown dieser Folie', () => {
  const slide = tasks(7);
  const plan = taskSchedule(config(slide), undefined);
  const start = 1_000_000;
  const countdown = scheduleCountdown(plan, start, 7)!;

  it('zeigt die Unteraufgabe der laufenden Phase', () => {
    expect(currentTaskStep(7, countdown, start)).toEqual({ index: 0, done: false });
    expect(currentTaskStep(7, countdown, start + 6 * 60_000)).toEqual({ index: 1, done: false });
    expect(currentTaskStep(7, countdown, start + 21 * 60_000)).toEqual({ index: 2, done: true });
  });

  it('hebt nichts hervor ohne Countdown oder mit dem Countdown einer anderen Folie', () => {
    expect(currentTaskStep(7, null, start)).toBeNull();
    expect(currentTaskStep(7, scheduleCountdown(plan, start, 8), start)).toBeNull();
    // Freier Countdown ohne Folie (z. B. „5 Minuten“ aus dem Steuerpult)
    expect(currentTaskStep(7, { endsAt: start + 60_000, seconds: 60 }, start)).toBeNull();
  });

  it('bleibt beim Verlängern und Überspringen an seiner Folie', () => {
    expect(extendCountdown(countdown, 60, start).slideId).toBe(7);
    expect(currentTaskStep(7, skipPhase(countdown, start + 1000), start + 1000)).toEqual({ index: 1, done: false });
  });
});

describe('groupTask – Aufgaben je Gruppe reihum', () => {
  const slide = config(tasks(1, { groupTasks: ['Thema A', 'Thema B'] }));

  it('verteilt die Aufgaben reihum auf die Gruppen', () => {
    expect([0, 1, 2, 3].map((i) => groupTask(slide, i))).toEqual(['Thema A', 'Thema B', 'Thema A', 'Thema B']);
  });

  it('gibt ohne Gruppenaufgaben oder ohne Gruppe nichts zurück', () => {
    expect(groupTask(config(tasks(1)), 0)).toBeNull();
    expect(groupTask(slide, null)).toBeNull();
  });
});

describe('Abhaken – validateResponse', () => {
  const c = config(tasks(1));

  it('nimmt nur vorhandene Unteraufgaben, ohne Doppelte, sortiert', () => {
    expect(validateResponse('tasks', c, { done: [2, 0, 2] })).toEqual({ ok: true, value: { done: [0, 2] } });
    expect(validateResponse('tasks', c, { done: [3] }).ok).toBe(false);
    expect(validateResponse('tasks', c, { done: [-1] }).ok).toBe(false);
  });

  it('erlaubt alles wieder abzuwählen', () => {
    expect(validateResponse('tasks', c, { done: [] })).toEqual({ ok: true, value: { done: [] } });
  });
});

describe('taskProgress – wer ist fertig', () => {
  const c = config(tasks(1));
  const names = new Map([
    [1, 'Anna'],
    [2, 'Ben'],
    [3, 'Cem'],
  ]);

  it('fertig ist, wer alle Unteraufgaben abgehakt hat; Namen alphabetisch, ohne Namen nur gezählt', () => {
    const p = taskProgress(
      c,
      [
        { participantId: 2, payload: { done: [0, 1, 2] } },
        { participantId: 1, payload: { done: [0, 1, 2] } },
        { participantId: 3, payload: { done: [0] } },
        { participantId: 9, payload: { done: [0, 1, 2] } },
      ],
      names,
    );
    expect(p.finished).toEqual(['Anna', 'Ben']);
    expect(p.finishedUnnamed).toBe(1);
    expect(p.steps).toEqual([4, 3, 3]);
    expect(p.working).toBe(1);
  });

  it('mit Zeitpunkt: zuletzt fertig geworden steht vorn, unabhängig von Beitritt und Alphabet', () => {
    const all = { done: [0, 1, 2] };
    const rows = [
      { participantId: 1, payload: all, at: 2000 },
      { participantId: 2, payload: all, at: 3000 },
      { participantId: 3, payload: all, at: 1000 },
    ];
    expect(taskProgress(c, rows, names).finished).toEqual(['Ben', 'Anna', 'Cem']);
    // Wer einen Haken zurücknimmt und neu setzt, ist wieder der Letzte
    expect(taskProgress(c, [rows[0]!, rows[1]!, { ...rows[2]!, at: 4000 }], names).finished).toEqual(['Cem', 'Ben', 'Anna']);
  });

  it('zählt Haken auf inzwischen gelöschten Unteraufgaben nicht als fertig', () => {
    const shorter = config(tasks(1, { steps: [{ label: 'Nur noch eine', minutes: 5 }] }));
    const p = taskProgress(shorter, [{ participantId: 1, payload: { done: [1, 2] } }], names);
    expect(p.finished).toEqual([]);
    expect(p.steps).toEqual([0]);
  });
});

describe('taskOpen – wer ist noch nicht fertig (nur Steuerpult)', () => {
  const c = config(tasks(1));
  const names = new Map([
    [1, 'Anna'],
    [2, 'Ben'],
    [3, 'Cem'],
    [4, 'Dora'],
  ]);

  it('alle mit Namen, die nicht alles abgehakt haben – auch ohne einen Haken; wer weiter ist, zuerst', () => {
    const open = taskOpen(
      c,
      [
        { participantId: 1, payload: { done: [0, 1, 2] } },
        { participantId: 2, payload: { done: [0] } },
        { participantId: 3, payload: { done: [0, 2] } },
        { participantId: 9, payload: { done: [0] } },
      ],
      names,
    );
    expect(open).toEqual([
      { name: 'Cem', done: 2 },
      { name: 'Ben', done: 1 },
      { name: 'Dora', done: 0 },
    ]);
  });
});

/**
 * Aufgabe je Gruppe als ausführlicher Arbeitsauftrag, z. B. ein angepasster Prompt für ein KI-Werkzeug.
 * Was schiefgehen kann: ein Prompt mit einigen Absätzen wird abgelehnt, oder seine Zeilenumbrüche
 * gehen verloren (dann ist er beim Kopieren unbrauchbar).
 */
describe('Aufgabe je Gruppe – lange Prompts', () => {
  const prompt = [
    'Du bist Assistent für die Einkaufsabteilung.',
    '',
    'Aufgabe: Fasse die drei Angebote im Anhang in einer Tabelle zusammen (Preis, Lieferzeit, Zahlungsziel).',
    'Markiere Abweichungen von unseren Standardkonditionen.',
  ]
    .join('\n')
    .repeat(8);

  it('nimmt einen Prompt mit Absätzen an und behält die Zeilenumbrüche', () => {
    expect(prompt.length).toBeGreaterThan(1000);
    const config = parseConfig('tasks', {
      title: 'Prompts testen',
      steps: [{ label: 'Ausprobieren', minutes: 10 }],
      groupTasks: [prompt, 'Kurz'],
    });
    expect(groupTask(config as never, 0, 0)).toBe(prompt.trim());
  });

  it('begrenzt die Länge weiterhin', () => {
    expect(() => parseConfig('tasks', { title: 'x', steps: [{ label: 'a', minutes: 1 }], groupTasks: ['x'.repeat(2001)] })).toThrow();
  });
});
