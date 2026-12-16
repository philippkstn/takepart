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
  it('in Beitrittsreihenfolge, groß geschrieben, Umlaute und Akzente bleiben', () => {
    expect(joinFaces([5, 1, 4, 2], names).faces).toEqual(['A', 'B', 'Ö', 'É']);
  });
  it('ohne Namen ein leerer Platz – die Person ist da, hat sich aber noch nicht vorgestellt', () => {
    expect(joinFaces([3, 1], names).faces).toEqual(['A', '']);
  });
  it('nie ganze Namen, nur ein Zeichen (auch bei Emoji vorn)', () => {
    const { faces } = joinFaces([1, 2, 4, 5, 6], names);
    expect(faces.every((f) => [...f].length <= 1)).toBe(true);
    expect(faces).toContain('👋');
  });
  it('höchstens so viele wie angegeben, der Rest wird gezählt', () => {
    const many = Array.from({ length: 80 }, (_, i) => i + 100);
    const v = joinFaces(many, new Map(), 60);
    expect(v.faces).toHaveLength(60);
    expect(v.more).toBe(20);
  });
  it('doppelte Verbindungen derselben Person zählen einmal', () => {
    expect(joinFaces([1, 1, 2], names).faces).toEqual(['A', 'B']);
  });
});
