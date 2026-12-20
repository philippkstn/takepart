import { describe, expect, it } from 'vitest';
import {
  downloadItemKey,
  downloadStats,
  pruneTaskTargets,
  releasedDownloads,
  remapTaskTargets,
  visibleTaskItems,
  type TaskAudience,
} from './downloads.ts';
import { scheduleCountdown } from './schedule.ts';
import { parseConfig, type Slide, type SlideConfigs } from './slides.ts';
import { initialRunState, type RunState } from './state.ts';
import { groupPlace, nextGroupTask, nextTaskStepAt, placeUrl, roleSeed, taskAudienceAt, taskRoles } from './taskGroups.ts';
import { groupTask, taskSchedule } from './tasks.ts';

const fid = (c: string) => c.repeat(32);
const LINK = 'https://firma.sharepoint.com/s/gruppe-b';
const cfg = (extra: Record<string, unknown> = {}): SlideConfigs['tasks'] =>
  parseConfig('tasks', {
    title: 'Stationen',
    steps: [
      { label: 'Station 1', minutes: 10 },
      { label: 'Station 2', minutes: 10 },
      { label: 'Station 3', minutes: 10 },
    ],
    ...extra,
  });
const slide = (id: number, config: SlideConfigs['tasks']): Slide => ({ id, type: 'tasks', position: id, config });
const teamsSlide = (id: number): Slide => ({ id, type: 'teams', position: id, config: parseConfig('teams', {}) });

describe('Rotation (Stationen)', () => {
  const rotating = cfg({ groupTasks: ['Markt', 'Kunde', 'Technik'], rotate: true });

  it('Gruppe i hat in Unteraufgabe s die Aufgabe (i + s) mod n', () => {
    expect(groupTask(rotating, 0, 0)).toBe('Markt');
    expect(groupTask(rotating, 0, 1)).toBe('Kunde');
    expect(groupTask(rotating, 2, 1)).toBe('Markt');
    expect(groupTask(rotating, 4, 2)).toBe('Markt'); // mehr Gruppen als Aufgaben: reihum weiter
  });

  it('ohne Rotation bleibt jede Gruppe bei ihrer Aufgabe, auch ältere Folien ohne das Feld', () => {
    const fixed = cfg({ groupTasks: ['Markt', 'Kunde'] });
    expect(groupTask(fixed, 1, 2)).toBe('Kunde');
    const { rotate: _gone, ...old } = fixed;
    expect(groupTask(old as SlideConfigs['tasks'], 1, 2)).toBe('Kunde');
  });

  it('vor dem Start gilt Unteraufgabe 0 (Standardwert)', () => {
    expect(groupTask(rotating, 1)).toBe('Kunde');
  });

  it('„Danach“: Aufgabe der nächsten Unteraufgabe, nicht nach der letzten und nicht ohne Rotation', () => {
    expect(nextGroupTask(rotating, 0, 0)).toBe('Kunde');
    expect(nextGroupTask(rotating, 0, 2)).toBeNull();
    expect(nextGroupTask(cfg({ groupTasks: ['Markt', 'Kunde'] }), 0, 0)).toBeNull();
    // Eine einzige Aufgabe rotiert nicht
    expect(nextGroupTask(cfg({ groupTasks: ['Markt'], rotate: true }), 0, 0)).toBeNull();
  });
});

describe('Rollen in der Gruppe', () => {
  const roles = ['Moderation', 'Zeit', 'Protokoll', 'Präsentation'];
  const holders = (map: Map<number, string[]>) => [...map.values()].flat().sort();

  it('mehr Mitglieder als Rollen: jede Rolle genau einmal, der Rest ohne Rolle', () => {
    const map = taskRoles(roles, [1, 2, 3, 4, 5, 6], 7);
    expect(holders(map)).toEqual([...roles].sort());
    expect([...map.values()].filter((r) => r.length === 0)).toHaveLength(2);
    expect([...map.values()].every((r) => r.length <= 1)).toBe(true);
  });

  it('weniger Mitglieder als Rollen: Rollen werden gebündelt, keine bleibt unbesetzt', () => {
    const map = taskRoles(roles, [10, 11], 3);
    expect(holders(map)).toEqual([...roles].sort());
    expect(map.get(10)).toHaveLength(2);
    expect(map.get(11)).toHaveLength(2);
  });

  it('ohne Rollen oder ohne Mitglieder: niemand bekommt etwas', () => {
    expect([...taskRoles([], [1, 2], 1).values()].flat()).toEqual([]);
    expect(taskRoles(roles, [], 1).size).toBe(0);
  });

  it('hängt nicht von der Reihenfolge der Einteilung ab', () => {
    expect(taskRoles(roles, [3, 1, 2], 5)).toEqual(taskRoles(roles, [1, 2, 3], 5));
  });

  it('wechselt über mehrere Folien: niemand hat überall dieselbe Rolle, alle kommen dran', () => {
    const members = [1, 2, 3, 4, 5, 6];
    const seen = new Map<number, Set<string>>();
    for (const slideId of [11, 12, 13, 14, 15, 16, 17, 18]) {
      for (const [id, r] of taskRoles(roles, members, roleSeed(slideId, 0))) {
        const set = seen.get(id) ?? new Set();
        for (const x of r) set.add(x);
        seen.set(id, set);
      }
    }
    for (const id of members) expect(seen.get(id)!.size).toBeGreaterThanOrEqual(2);
  });

  it('Gruppen derselben Folie bekommen verschiedene Versätze', () => {
    const seeds = new Set([0, 1, 2, 3, 4, 5].map((t) => roleSeed(42, t) % 4));
    expect(seeds.size).toBeGreaterThan(1);
  });

  it('Nachzügler: alle Rollen bleiben besetzt, jede genau einmal', () => {
    const before = taskRoles(roles, [1, 2, 3, 4], 9);
    const after = taskRoles(roles, [1, 2, 3, 4, 99], 9);
    expect(holders(before)).toEqual([...roles].sort());
    expect(holders(after)).toEqual([...roles].sort());
  });
});

describe('Treffpunkt je Gruppe', () => {
  it('reihum wie die Aufgaben; ohne Treffpunkte oder ohne Gruppe nichts (auch ältere Folien)', () => {
    const c = cfg({ places: ['Raum 1.12', 'https://teams.microsoft.com/l/meetup-join/abc'] });
    expect(groupPlace(c, 0)).toBe('Raum 1.12');
    expect(groupPlace(c, 3)).toBe('https://teams.microsoft.com/l/meetup-join/abc');
    expect(groupPlace(c, null)).toBeNull();
    expect(groupPlace(cfg(), 0)).toBeNull();
    const { places: _gone, ...old } = c;
    expect(groupPlace(old as SlideConfigs['tasks'], 0)).toBeNull();
  });

  it('Link nur, wenn der ganze Text eine http(s)-Adresse ist', () => {
    expect(placeUrl('https://zoom.us/j/123?pwd=x')).toBe('https://zoom.us/j/123?pwd=x');
    expect(placeUrl('  http://raum.example/a  ')).toBe('http://raum.example/a');
    expect(placeUrl('javascript:alert(1)')).toBeNull();
    expect(placeUrl('Raum 3 oder https://zoom.us/j/1')).toBeNull();
    expect(placeUrl('ftp://server/datei')).toBeNull();
    expect(placeUrl('Raum 2.04')).toBeNull();
    expect(placeUrl('data:text/html,<b>x</b>')).toBeNull();
  });
});

describe('Unterlagen je Gruppe und je Unteraufgabe', () => {
  const fa = { id: fid('a'), name: 'Fall A.pdf', size: 100 };
  const fb = { id: fid('b'), name: 'Fall B.pdf', size: 200 };
  const all = { id: fid('c'), name: 'Für alle.pdf', size: 300 };
  const later = { id: fid('d'), name: 'Lösung.pdf', size: 400 };
  const link = { label: 'Board Gruppe B', url: LINK };
  const config = cfg({
    files: [fa, fb, all, later],
    links: [link],
    targets: [
      { key: downloadItemKey(fa), group: 0, step: null },
      { key: downloadItemKey(fb), group: 1, step: null },
      { key: downloadItemKey(later), group: null, step: 2 },
      { key: downloadItemKey(link), group: 1, step: 1 },
      // Verwaiste Einträge (Datei entfernt) gelten nicht
      { key: `f:${fid('z')}`, group: 0, step: null },
    ],
  });
  const names = (a: TaskAudience) => {
    const v = visibleTaskItems(config, a);
    return [...v.files.map((f) => f.name), ...v.links.map((l) => l.label)];
  };

  it('Gruppe A sieht nur ihre und die allgemeinen Unterlagen', () => {
    expect(names({ groups: true, team: 0, step: null })).toEqual(['Fall A.pdf', 'Für alle.pdf']);
  });

  it('Schritt-Unterlagen erst ab der Unteraufgabe, vor dem Start der Phasen nicht', () => {
    expect(names({ groups: true, team: 1, step: null })).toEqual(['Fall B.pdf', 'Für alle.pdf']);
    expect(names({ groups: true, team: 1, step: 1 })).toEqual(['Fall B.pdf', 'Für alle.pdf', 'Board Gruppe B']);
    expect(names({ groups: true, team: 1, step: 2 })).toEqual(['Fall B.pdf', 'Für alle.pdf', 'Lösung.pdf', 'Board Gruppe B']);
  });

  it('wer in keiner Gruppe ist (Einteilung vorhanden), bekommt keine Gruppen-Unterlagen', () => {
    expect(names({ groups: true, team: null, step: Number.POSITIVE_INFINITY })).toEqual(['Für alle.pdf', 'Lösung.pdf']);
  });

  it('ohne Gruppen (keine Einteilung oder abgeschaltet) gelten Gruppen-Ziele nicht – sonst bekäme sie niemand', () => {
    expect(names({ groups: false, team: null, step: null })).toEqual(['Fall A.pdf', 'Fall B.pdf', 'Für alle.pdf']);
  });

  it('Folie ohne `targets` (ältere Folie): alles für alle', () => {
    const { targets: _gone, ...old } = config;
    const v = visibleTaskItems(old as SlideConfigs['tasks'], { groups: true, team: null, step: null });
    expect(v.files).toHaveLength(4);
    expect(v.links).toHaveLength(1);
  });

  it('Kopfzeile: Kennungen fremder Gruppen erreichen das Handy nie', () => {
    const s = slide(5, config);
    const forB = releasedDownloads([s], [5], () => ({ groups: true, team: 1, step: null }));
    const json = JSON.stringify(forB);
    expect(json).not.toContain(fa.id);
    expect(json).not.toContain(later.id);
    expect(json).not.toContain(LINK); // Schritt 1 noch nicht erreicht
    expect(json).toContain(fb.id);
  });

  it('Kopfzeile ohne Angabe der Person: nur Unterlagen für alle', () => {
    const json = JSON.stringify(releasedDownloads([slide(5, config)], [5]));
    expect(json).not.toContain(fa.id);
    expect(json).not.toContain(fb.id);
    expect(json).not.toContain(later.id);
    expect(json).toContain(all.id);
  });

  it('Folie, von der eine Person nichts sehen darf, fällt aus der Kopfzeile', () => {
    const only = cfg({ files: [fa], targets: [{ key: downloadItemKey(fa), group: 0, step: null }] });
    expect(releasedDownloads([slide(6, only)], [6], () => ({ groups: true, team: 1, step: null }))).toEqual([]);
  });

  it('Steuerpult-Statistik nennt das Ziel je Eintrag', () => {
    const [stats] = downloadStats([slide(5, config)], [5], [], new Map());
    expect(stats!.items.map((i) => [i.label, i.group, i.step])).toEqual([
      ['Fall A.pdf', 0, null],
      ['Fall B.pdf', 1, null],
      ['Für alle.pdf', null, null],
      ['Lösung.pdf', null, 2],
      ['Board Gruppe B', 1, 1],
    ]);
  });

  it('Schritt hinter der letzten Unteraufgabe (Unteraufgabe gelöscht) gilt als letzte', () => {
    const short = cfg({
      steps: [{ label: 'Nur eine', minutes: 5 }],
      files: [later],
      targets: [{ key: downloadItemKey(later), group: null, step: 2 }],
    });
    expect(visibleTaskItems(short, { groups: false, team: null, step: 0 }).files).toHaveLength(1);
    expect(visibleTaskItems(short, { groups: false, team: null, step: null }).files).toHaveLength(0);
  });

  it('Aufräumen: verwaiste und wirkungslose Einträge fallen weg, doppelte zählen einmal', () => {
    const pruned = pruneTaskTargets({
      ...config,
      targets: [...config.targets, { key: downloadItemKey(all), group: null, step: null }, { key: downloadItemKey(fa), group: 1, step: 0 }],
    });
    expect(pruned.map((t) => t.key)).toEqual([downloadItemKey(fa), downloadItemKey(fb), downloadItemKey(later), downloadItemKey(link)]);
    expect(pruned[0]).toEqual({ key: downloadItemKey(fa), group: 0, step: null });
  });

  it('Kopie/Import: Datei-Schlüssel folgen den neuen Kennungen, Links bleiben, unbekannte fallen weg', () => {
    const map = new Map([
      [fa.id, fid('x')],
      [fb.id, fid('y')],
    ]);
    expect(remapTaskTargets(config.targets, (id) => map.get(id))).toEqual([
      { key: `f:${fid('x')}`, group: 0, step: null },
      { key: `f:${fid('y')}`, group: 1, step: null },
      { key: downloadItemKey(link), group: 1, step: 1 },
    ]);
    expect(remapTaskTargets(undefined, () => undefined)).toEqual([]);
  });
});

describe('Wer gehört zu welcher Gruppe, wie weit ist die Folie', () => {
  const t = slide(3, cfg({ groupTasks: ['A', 'B'] }));
  const slides = [teamsSlide(1), slide(2, cfg()), t, slide(4, cfg())];
  const now = 1_000_000;
  const state = (extra: Partial<RunState> = {}): RunState => ({
    ...initialRunState(3),
    teams: { '1': [[10, 11], [12]] },
    ...extra,
  });

  it('Gruppe aus der Einteilung vor der Folie; Unbekannte ohne Gruppe', () => {
    expect(taskAudienceAt(slides, 2, state(), 12, now)).toEqual({ groups: true, team: 1, step: null });
    expect(taskAudienceAt(slides, 2, state(), 99, now)).toEqual({ groups: true, team: null, step: null });
    expect(taskAudienceAt(slides, 2, state(), null, now).team).toBeNull();
  });

  it('ohne Einteilung davor oder mit abgeschalteten Gruppen keine Gruppen', () => {
    expect(taskAudienceAt(slides, 2, state({ teams: {} }), 12, now).groups).toBe(false);
    const off = [teamsSlide(1), slide(3, cfg({ groups: false }))];
    expect(taskAudienceAt(off, 1, state(), 12, now)).toEqual({ groups: false, team: null, step: null });
  });

  it('Unteraufgabe aus dem Countdown dieser Folie; ein fremder Countdown zählt nicht', () => {
    const countdown = scheduleCountdown(taskSchedule(t.config as SlideConfigs['tasks'], undefined), now, 3)!;
    expect(taskAudienceAt(slides, 2, state({ countdown }), 10, now).step).toBe(0);
    expect(taskAudienceAt(slides, 2, state({ countdown }), 10, now + 11 * 60_000).step).toBe(1);
    expect(taskAudienceAt(slides, 2, state({ countdown: { ...countdown, slideId: 4 } }), 10, now).step).toBeNull();
  });

  it('nach der Folie sind alle Unteraufgaben erreicht, davor keine', () => {
    expect(taskAudienceAt(slides, 2, state({ slideId: 4 }), 10, now).step).toBe(Number.POSITIVE_INFINITY);
    expect(taskAudienceAt(slides, 2, state({ slideId: 2 }), 10, now).step).toBeNull();
  });

  it('nächster Wechsel der Unteraufgabe zum Aufwecken; nach der letzten keiner', () => {
    const countdown = scheduleCountdown(taskSchedule(t.config as SlideConfigs['tasks'], undefined), now, 3)!;
    expect(nextTaskStepAt(countdown, now)).toBe(now + 10 * 60_000);
    expect(nextTaskStepAt(countdown, now + 25 * 60_000)).toBeNull();
    expect(nextTaskStepAt(null, now)).toBeNull();
  });

  it('offene Unteraufgabe (ohne feste Zeit) hat keinen Wechselzeitpunkt – sie endet nur von Hand', () => {
    const countdown = {
      endsAt: now + 10 * 60_000,
      seconds: 600,
      slideId: 3,
      phases: [
        { label: 'Ohne Zeit', seconds: 0, open: true },
        { label: 'Danach', seconds: 600 },
      ],
    };
    expect(nextTaskStepAt(countdown, now)).toBeNull();
    expect(nextTaskStepAt(countdown, now + 60 * 60_000)).toBeNull();
  });
});
