import { buildSentence, sentenceStart, type BrandView, type DisplayView, type Slide } from '@slides/shared';

/**
 * Beamer-Ansicht einer Folie ohne Live-Daten – für die Vorschau im Editor und
 * „nächste Folie“ in der Referentenansicht.
 */
export function staticPreview(
  slide: Slide,
  opts: {
    title: string;
    brand: BrandView | null;
    index: number;
    count: number;
    code?: string | null;
    buildStep?: number;
    podiumHidden?: boolean;
  },
): DisplayView {
  return {
    kind: 'display',
    run: { id: 0, title: opts.title, code: opts.code === undefined ? '123456' : opts.code, ended: false, brand: opts.brand },
    serverTime: Date.now(),
    participants: 0,
    slide,
    slideIndex: opts.index,
    slideCount: opts.count,
    locked: false,
    resultsVisible: false,
    answers: 0,
    results: null,
    quiz: slide.type === 'quiz' ? { phase: 'ready', closesAt: null, revealed: false } : null,
    sentence:
      slide.type === 'sentence'
        ? {
            text: buildSentence(slide.config.start, []),
            start: sentenceStart(slide.config.start),
            appended: [],
            round: 1,
            revealed: false,
            done: false,
          }
        : null,
    posts: [],
    spotlight: null,
    spotlightQuestion: false,
    leaderboard: null,
    showJoin: false,
    preload: [],
    teams: slide.type === 'teams' ? { groups: [], unassigned: [], unnamed: 0 } : null,
    // Ohne Angabe im Endzustand (alle Animationen aufgedeckt)
    buildStep: opts.buildStep ?? 50,
    blank: null,
    board: null,
    // Im Steuerpult verdeckte Stufen statt der Beispielnamen des Editors – die sähen dort wie echte Sieger aus
    podium: opts.podiumHidden ? { places: [null, null, null], rest: [], more: 0, total: 0 } : null,
    countdown: null,
  };
}
