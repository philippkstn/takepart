import type { HostCommand, QuizState } from './state.ts';
import type { SlideConfigs } from './slides.ts';

/**
 * „Weiter“ (Knopf, Presenter, Pfeiltasten) auf einer Quizfrage führt durch die Frage, bevor
 * es weiterblättert: erst starten, dann die Zeit stoppen (nur solange sie noch läuft), dann
 * auflösen, dann die nächste Folie. `null` = normal blättern. „Zurück“ blättert immer normal.
 * `now` in Serverzeit: Läuft die Zeit von selbst ab, steht im Zustand weiter `open`.
 */
export function quizStep(quiz: QuizState | undefined, delta: number, now: number): 'quiz-start' | 'quiz-close' | 'quiz-reveal' | null {
  if (delta <= 0) return null;
  if (!quiz || quiz.phase === 'ready') return 'quiz-start';
  if (quiz.revealed) return null;
  const running = quiz.phase === 'open' && (quiz.closesAt === null || now < quiz.closesAt);
  return running ? 'quiz-close' : 'quiz-reveal';
}

/** Was „Weiter“ auf der aktuellen Folie zuerst tut, bevor es blättert */
export type SlideStep = 'quiz-start' | 'quiz-close' | 'quiz-reveal' | 'results' | 'teams' | 'downloads';

/**
 * „Weiter“ führt durch die Folie: Quizfrage starten, stoppen und auflösen (`quizStep`), bei „Erst
 * aufdecken“ die verborgenen Ergebnisse zeigen, auf der Gruppen-Folie einteilen, auf der
 * Datei-Folie freigeben (ohne „beim Zeigen freigeben“, nur mit Dateien oder Links).
 * `null` = normal blättern; „Zurück“ blättert immer. Configs kommen ungeparst aus der
 * DB – deshalb defensiv gelesen.
 */
export function slideStep(
  slide: { id: number; type: string; config: unknown },
  state: { quiz: Record<string, QuizState>; resultsVisible: boolean; teams?: Record<string, number[][]>; downloads?: number[] },
  delta: number,
  now: number,
): SlideStep | null {
  if (delta <= 0) return null;
  const config = (slide.config ?? {}) as Record<string, unknown>;
  switch (slide.type) {
    case 'quiz':
      return quizStep(state.quiz[slide.id], delta, now);
    case 'teams':
      return (state.teams?.[slide.id]?.length ?? 0) === 0 ? 'teams' : null;
    case 'download': {
      const items = (Array.isArray(config.files) ? config.files.length : 0) + (Array.isArray(config.links) ? config.links.length : 0);
      if (config.releaseOnShow === true || items === 0) return null;
      return (state.downloads ?? []).includes(slide.id) ? null : 'downloads';
    }
  }
  return config.startHidden === true && !state.resultsVisible ? 'results' : null;
}

/** Gruppen-Folie: Einteilung mit der Voreinstellung der Folie (wie „Gruppen bilden“ im Steuerpult; Taste G und „Weiter“) */
export function teamsCommand(slideId: number, config: SlideConfigs['teams']): Extract<HostCommand, { action: 'teams-make' }> {
  const mode = config.splitBy ?? 'size';
  const n = mode === 'count' ? (config.groupCount ?? 4) : (config.groupSize ?? 4);
  const tags = config.tags ?? [];
  const compose = tags.length > 0 ? (config.compose ?? 'mix') : 'random';
  const pools = compose === 'same' ? Object.fromEntries([...tags.map((_, i) => String(i)), 'none'].map((k, i) => [k, i])) : undefined;
  return { action: 'teams-make', slideId, mode, n, mix: compose === 'mix', pools };
}
