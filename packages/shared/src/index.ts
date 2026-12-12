import { z } from 'zod';

// Validierungsmeldungen auf Deutsch – sie erscheinen direkt in der Oberfläche.
z.config(z.locales.de());

export * from './slides.ts';
export * from './responses.ts';
export * from './results.ts';
export * from './state.ts';
export * from './words.ts';
export * from './deck.ts';
export * from './board.ts';
export * from './teams.ts';
export * from './moderation.ts';
export * from './breakout.ts';
export * from './blocks.ts';
export * from './templates.ts';
export * from './rehearsal.ts';
export * from './schedule.ts';
export * from './similar.ts';
export * from './about.ts';
export * from './buildFit.ts';
export * from './buildSplit.ts';
export * from './textLayer.ts';
export * from './ink.ts';
export * from './editing.ts';
export * from './sync.ts';
export * from './versionDiff.ts';
export * from './buildCover.ts';
export * from './buildParagraphs.ts';
export * from './slideGoals.ts';
export * from './sections.ts';
export * from './addin.ts';
export * from './skipped.ts';
export * from './syncEntries.ts';
export * from './downloads.ts';
export * from './presentationList.ts';
export * from './tasks.ts';
export * from './taskSummary.ts';
