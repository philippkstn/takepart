import { describe, expect, it } from 'vitest';
import { latecomerTarget } from './breakout.ts';
import { sameName } from './responses.ts';

describe('Gleicher Name beim Wiederkommen', () => {
  it('erkennt den Namen trotz Groß-/Kleinschreibung und Leerraum', () => {
    expect(sameName('Anna', 'anna')).toBe(true);
    expect(sameName('  Anna   Maria ', 'anna maria')).toBe(true);
    expect(sameName('ANNA', 'Anna')).toBe(true);
  });

  it('erkennt Umlaute unabhängig von der Unicode-Schreibweise (iOS tippt teils zerlegt)', () => {
    expect(sameName('Jörg', 'Jörg')).toBe(true);
  });

  it('hält verschiedene Namen auseinander', () => {
    expect(sameName('Anna', 'Anne')).toBe(false);
    expect(sameName('Jorg', 'Jörg')).toBe(false);
    expect(sameName('Anna', 'Anna M.')).toBe(false);
  });
});

describe('Nachzügler in die laufende Gruppeneinteilung', () => {
  const slides = [
    { id: 1, type: 'text' },
    { id: 2, type: 'teams' },
    { id: 3, type: 'tasks' },
    { id: 4, type: 'teams' },
    { id: 5, type: 'board' },
  ];
  const teams = { '2': [[10, 11], [12]] };

  it('teilt nichts zu, solange es keine Einteilung gibt', () => {
    expect(latecomerTarget(slides, 2, undefined, 99)).toBeNull();
    expect(latecomerTarget(slides, 2, {}, 99)).toBeNull();
  });

  it('teilt nichts zu, bevor die Einteilung erreicht ist', () => {
    expect(latecomerTarget(slides, 0, teams, 99)).toBeNull();
  });

  it('überlässt die Gruppen-Folie selbst der Moderation (Kennzeichnung kommt dort noch)', () => {
    expect(latecomerTarget(slides, 1, teams, 99)).toBeNull();
    expect(latecomerTarget(slides, 3, teams, 99)).toBeNull();
  });

  it('nimmt auf späteren Folien die letzte Einteilung davor', () => {
    expect(latecomerTarget(slides, 2, teams, 99)).toBe(2);
    // Folie 4 hat (noch) keine Einteilung – es gilt weiter die von Folie 2
    expect(latecomerTarget(slides, 4, teams, 99)).toBe(2);
    expect(latecomerTarget(slides, 4, { ...teams, '4': [[10], [99]] }, 98)).toBe(4);
  });

  it('lässt Personen in Ruhe, die schon eine Gruppe haben', () => {
    expect(latecomerTarget(slides, 2, teams, 12)).toBeNull();
  });
});
