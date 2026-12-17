import { describe, expect, it } from 'vitest';
import { quizStep } from './quizStep.ts';
import type { QuizState } from './state.ts';

const q = (phase: QuizState['phase'], revealed = false): QuizState => ({ phase, openedAt: phase === 'ready' ? null : 1, closesAt: null, revealed });

describe('„Weiter“ auf einer Quizfrage', () => {
  it('noch nicht gestartet (auch ohne Zustand): erst starten', () => {
    expect(quizStep(undefined, 1)).toBe('quiz-start');
    expect(quizStep(q('ready'), 1)).toBe('quiz-start');
  });
  it('läuft oder Zeit abgelaufen: auflösen (ohne auf den Timer zu warten)', () => {
    expect(quizStep(q('open'), 1)).toBe('quiz-reveal');
    expect(quizStep(q('closed'), 1)).toBe('quiz-reveal');
  });
  it('aufgelöst: normal weiterblättern', () => {
    expect(quizStep(q('closed', true), 1)).toBeNull();
  });
  it('„Zurück“ blättert immer normal – nie eine Frage zurücksetzen', () => {
    expect(quizStep(undefined, -1)).toBeNull();
    expect(quizStep(q('open'), -1)).toBeNull();
  });
});
