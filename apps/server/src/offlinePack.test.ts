import { parseConfig, type Slide } from '@slides/shared';
import { describe, expect, it } from 'vitest';
import { draftSnapshot, offlinePack } from './offline.ts';

/*
 * Vorrat einer Präsentation ohne Durchführung (Start ganz ohne Netz). Schief geht es, wenn
 *  1. er mit einer ausgeblendeten Folie beginnt,
 *  2. eine leere oder ganz ausgeblendete Präsentation ihn scheitern lässt,
 *  3. die Beamer-Ansichten eine Quizlösung tragen,
 *  4. die Einstellung „Anonym auf dem Beamer“ oder „Erst aufdecken“ der ersten Folie verloren geht,
 *  5. Notizen, Ablaufplan oder ausgeblendete Folien fehlen.
 */
const slides = [
  { id: 1, type: 'open', config: parseConfig('open', { question: 'Ausgeblendet?' }) },
  { id: 2, type: 'open', config: { ...parseConfig('open', { question: 'Verdeckt?' }), startHidden: true } },
  { id: 3, type: 'quiz', config: parseConfig('quiz', { question: 'Wie viele?', options: ['1', '2'], correct: [1] }) },
] as Slide[];

const pack = (over: Partial<Parameters<typeof draftSnapshot>[0]> = {}) =>
  offlinePack(
    draftSnapshot({
      presentationId: 9,
      title: 'Test',
      brand: null,
      shareSlides: false,
      rejoinHint: { enabled: true, minLost: 2, minutes: 5 },
      anonymous: false,
      targetMinutes: null,
      slides,
      schedule: new Map([[2, { plannedMinutes: 7, phases: [], autoCountdown: false }]]),
      sections: new Map(),
      skipped: new Set([1]),
      now: 1000,
      ...over,
    }),
    new Map([[2, 'Notiz zwei']]),
    '2026-01-01T00:00:00.000Z',
  );

describe('Vorrat einer Präsentation', () => {
  it('beginnt mit der ersten sichtbaren Folie (1), samt Notiz, Plan und „Erst aufdecken“ (4, 5)', () => {
    const { view, deck } = pack();
    expect(view.slide?.id).toBe(2);
    expect(view.notes).toBe('Notiz zwei');
    expect(view.display.resultsVisible).toBe(false);
    expect(view.slides.map((s) => [s.id, !!s.skipped, s.plannedMinutes])).toEqual([
      [1, true, null],
      [2, false, 7],
      [3, false, null],
    ]);
    expect(deck.slides.map((s) => s.skipped)).toEqual([true, false, false]);
  });

  it('hält eine leere und eine ganz ausgeblendete Präsentation aus (2)', () => {
    expect(pack({ slides: [], skipped: new Set() })).toMatchObject({ view: { slide: null }, deck: { slides: [] } });
    expect(pack({ skipped: new Set([1, 2, 3]) }).view.slide?.id).toBe(1);
  });

  it('verrät dem Beamer keine Quizlösung (3) und bleibt anonym (4)', () => {
    const { deck, view } = pack({ anonymous: true });
    expect(deck.slides[2]!.display.slide!.config).not.toHaveProperty('correct');
    expect(view.display.anonymous).toBe(true);
    expect(deck.slides.every((s) => s.display.anonymous)).toBe(true);
  });
});
