import type { QuizState } from './state.ts';

/**
 * „Weiter“ (Knopf, Presenter, Pfeiltasten) auf einer Quizfrage führt durch die Frage, bevor
 * es weiterblättert: erst starten, dann auflösen (auch während der Timer noch läuft), dann
 * die nächste Folie. `null` = normal blättern. „Zurück“ blättert immer normal.
 */
export function quizStep(quiz: QuizState | undefined, delta: number): 'quiz-start' | 'quiz-reveal' | null {
  if (delta <= 0) return null;
  if (!quiz || quiz.phase === 'ready') return 'quiz-start';
  if (!quiz.revealed) return 'quiz-reveal';
  return null;
}
