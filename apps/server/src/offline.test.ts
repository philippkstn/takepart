import { initialRunState, parseConfig, type Slide } from '@slides/shared';
import { describe, expect, it } from 'vitest';
import { offlineDisplays } from './offline.ts';
import type { Snapshot } from './snapshot.ts';

/*
 * Das Steuerpult reicht diese Ansichten im Ausfall ungeprüft an den Beamer weiter. Schief geht es, wenn
 *  1. eine Quizlösung oder eine Dateikennung darin steht,
 *  2. bei „Anonym auf dem Beamer“ echte Namen darin stehen,
 *  3. Ergebnisse, Beiträge oder Einblendungen der gerade gezeigten Folie auf anderen Folien auftauchen,
 *  4. „Erst aufdecken“ ignoriert wird.
 */
const slides = [
  { id: 1, type: 'open', config: parseConfig('open', { question: 'Was fehlt?' }) },
  { id: 2, type: 'quiz', config: { ...parseConfig('quiz', { question: 'Wie viele?', options: ['1', '2'], correct: [1] }) } },
  { id: 3, type: 'open', config: { ...parseConfig('open', { question: 'Verdeckt?' }), startHidden: true } },
  {
    id: 4,
    type: 'download',
    config: { ...parseConfig('download', { title: 'Unterlagen' }), files: [{ id: 'geheime-kennung', name: 'Heft.pdf', size: 1 }] },
  },
] as Slide[];

const snap = (anonymous: boolean): Snapshot =>
  ({
    run: {
      id: 1,
      title: 'Test',
      code: '123456',
      ended: false,
      brand: null,
      state: {
        ...initialRunState(1),
        spotlight: 7,
        leaderboard: true,
        blank: 'black',
        turns: { order: [5], current: 0, shown: true },
      },
      rejoinHint: { enabled: true, minLost: 2, minutes: 5 },
      anonymous,
    },
    slides,
    schedule: new Map(),
    current: slides[0],
    index: 0,
    responses: [{ participantId: 5, payload: { text: 'x' } }],
    posts: [{ id: 7, participantId: 5, authorName: 'Anna', text: 'Kaffee', column: null, status: 'visible', votes: 0, createdAt: 1 }],
    board: null,
    parking: [],
    recall: null,
    votes: new Map(),
    names: new Map([[5, 'Anna']]),
    fakeIds: new Set(),
    downloadRows: [],
    participantTotal: 1,
    teamTags: new Map(),
    leaderboard: [{ participantId: 5, name: 'Anna', points: 1, correct: 1, rank: 1 }],
    counts: new Map(),
    now: 1000,
  }) as unknown as Snapshot;

describe('Beamer-Ansichten für den Ausfall', () => {
  it('enthalten weder Quizlösung noch Dateikennung (1)', () => {
    const views = offlineDisplays(snap(false));
    expect(views.map((v) => v.slide?.id)).toEqual([1, 2, 3, 4]);
    expect(views[1]!.slide!.config).not.toHaveProperty('correct');
    expect(JSON.stringify(views)).not.toContain('geheime-kennung');
  });

  it('tragen im anonymen Modus keine echten Namen (2)', () => {
    expect(JSON.stringify(offlineDisplays(snap(true)))).not.toContain('Anna');
  });

  it('beginnen ohne Beiträge und Einblendungen der gezeigten Folie (3)', () => {
    for (const v of offlineDisplays(snap(false))) {
      expect(v).toMatchObject({ posts: [], spotlight: null, leaderboard: null, blank: null, answers: 0 });
      expect(v.turns?.shown ?? false).toBe(false);
    }
  });

  it('halten „Erst aufdecken“ ein (4)', () => {
    expect(offlineDisplays(snap(false)).map((v) => v.resultsVisible)).toEqual([true, true, false, true]);
  });
});
