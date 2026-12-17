import { describe, expect, it } from 'vitest';
import { joinFaces } from './joinFaces.ts';

const names = new Map([
  [1, 'anna'],
  [2, 'Ben'],
  [4, '  Özlem '],
  [5, 'Émile'],
  [6, '👋 Kim'],
]);

describe('Beitritts-Folie: Anfangsbuchstaben der Verbundenen', () => {
  const initials = (ids: number[]) => joinFaces(ids, names).faces.map((f) => f.initial);
  it('in Beitrittsreihenfolge, groß geschrieben, Umlaute und Akzente bleiben', () => {
    expect(initials([5, 1, 4, 2])).toEqual(['A', 'B', 'Ö', 'É']);
  });
  it('ohne Namen ein leerer Platz – die Person ist da, hat sich aber noch nicht vorgestellt', () => {
    expect(joinFaces([3, 1], names).faces).toEqual([
      { initial: 'A', name: 'anna' },
      { initial: '', name: '' },
    ]);
  });
  it('Anfangsbuchstabe ist ein einziges Zeichen, auch bei Emoji vorn', () => {
    expect(initials([1, 2, 4, 5, 6]).every((f) => [...f].length <= 1)).toBe(true);
    expect(initials([6])).toEqual(['👋']);
  });
  it('Name für die kurze Pille: ohne Leerraum am Rand, lange Namen gekürzt', () => {
    const long = new Map([[1, '  Maximiliane-Friederike von Hohenzollern  ']]);
    const [face] = joinFaces([1], long).faces;
    expect(face!.name.startsWith('Maximiliane')).toBe(true);
    expect([...face!.name].length).toBeLessThanOrEqual(20);
    expect(face!.name.endsWith('…')).toBe(true);
  });
  it('höchstens so viele wie angegeben, der Rest wird gezählt', () => {
    const many = Array.from({ length: 80 }, (_, i) => i + 100);
    const v = joinFaces(many, new Map(), 60);
    expect(v.faces).toHaveLength(60);
    expect(v.more).toBe(20);
  });
  it('doppelte Verbindungen derselben Person zählen einmal', () => {
    expect(initials([1, 1, 2])).toEqual(['A', 'B']);
  });
});
