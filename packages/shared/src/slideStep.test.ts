import { describe, expect, it } from 'vitest';
import { quizStep, slideStep } from './slideStep.ts';
import type { QuizState } from './state.ts';

/** Endzeit der Frage in den Tests */
const END = 20_000;
const q = (phase: QuizState['phase'], revealed = false): QuizState => ({
  phase,
  openedAt: phase === 'ready' ? null : 1,
  closesAt: phase === 'ready' ? null : END,
  revealed,
});

describe('„Weiter“ auf einer Quizfrage', () => {
  it('noch nicht gestartet (auch ohne Zustand): erst starten', () => {
    expect(quizStep(undefined, 1, 0)).toBe('quiz-start');
    expect(quizStep(q('ready'), 1, 0)).toBe('quiz-start');
  });
  it('Zeit läuft noch: erst stoppen, nicht gleich auflösen', () => {
    expect(quizStep(q('open'), 1, END - 1)).toBe('quiz-close');
  });
  it('Zeit von selbst abgelaufen (gespeichert steht weiter „open“): auflösen, kein leerer Klick zum Stoppen', () => {
    expect(quizStep(q('open'), 1, END)).toBe('quiz-reveal');
  });
  it('von Hand gestoppt: auflösen', () => {
    expect(quizStep(q('closed'), 1, END - 1)).toBe('quiz-reveal');
  });
  it('aufgelöst: normal weiterblättern', () => {
    expect(quizStep(q('closed', true), 1, 0)).toBeNull();
  });
  it('„Zurück“ blättert immer normal – nie eine Frage zurücksetzen', () => {
    expect(quizStep(undefined, -1, 0)).toBeNull();
    expect(quizStep(q('open'), -1, 0)).toBeNull();
  });
});

describe('„Weiter“ führt durch die Folie', () => {
  const base = { quiz: {}, resultsVisible: true, teams: {}, downloads: [] as number[] };
  const choice = (startHidden: boolean) => ({ id: 1, type: 'choice', config: { startHidden } }) as const;
  const teams = { id: 2, type: 'teams', config: {} } as const;
  const download = (releaseOnShow: boolean, files = 1) =>
    ({ id: 3, type: 'download', config: { releaseOnShow, files: Array.from({ length: files }, () => ({})), links: [] } }) as const;

  it('erst aufdecken: verborgene Ergebnisse werden aufgedeckt, danach wird geblättert', () => {
    expect(slideStep(choice(true), { ...base, resultsVisible: false }, 1, 0)).toBe('results');
    expect(slideStep(choice(true), base, 1, 0)).toBeNull();
  });
  it('Ergebnisse von Hand verborgen (ohne „Erst aufdecken“): Weiter blättert, deckt nicht auf', () => {
    expect(slideStep(choice(false), { ...base, resultsVisible: false }, 1, 0)).toBeNull();
  });
  it('Gruppen bilden: erst einteilen, mit Einteilung blättern', () => {
    expect(slideStep(teams, base, 1, 0)).toBe('teams');
    expect(slideStep(teams, { ...base, teams: { 2: [] } }, 1, 0)).toBe('teams');
    expect(slideStep(teams, { ...base, teams: { 2: [[5, 6], [7]] } }, 1, 0)).toBeNull();
  });
  it('Datei-Folie: erst freigeben, freigegeben blättern', () => {
    expect(slideStep(download(false), base, 1, 0)).toBe('downloads');
    expect(slideStep(download(false), { ...base, downloads: [3] }, 1, 0)).toBeNull();
  });
  it('Datei-Folie mit „beim Zeigen freigeben“ oder ohne Dateien und Links: blättern', () => {
    expect(slideStep(download(true), base, 1, 0)).toBeNull();
    expect(slideStep(download(false, 0), base, 1, 0)).toBeNull();
  });
  it('Quizfrage wie bisher', () => {
    expect(slideStep({ id: 4, type: 'quiz', config: {} }, base, 1, 0)).toBe('quiz-start');
  });
  it('„Zurück“ blättert immer', () => {
    expect(slideStep(choice(true), { ...base, resultsVisible: false }, -1, 0)).toBeNull();
    expect(slideStep(teams, base, -1, 0)).toBeNull();
    expect(slideStep(download(false), base, -1, 0)).toBeNull();
  });
  it('andere Folien: blättern', () => {
    expect(slideStep({ id: 5, type: 'content', config: {} }, base, 1, 0)).toBeNull();
  });
});
