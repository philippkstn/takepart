import { describe, expect, it } from 'vitest';
import { capPostsForPhones } from './postCap.ts';

const post = (id: number, participantId: number | null) => ({ id, participantId });
const list = (n: number, owner = (i: number): number | null => 100 + i) => Array.from({ length: n }, (_, i) => post(i + 1, owner(i)));
const ids = (r: { posts: readonly { id: number }[] }) => r.posts.map((p) => p.id);

describe('Beiträge für Handys begrenzen', () => {
  it('lässt kurze Listen unverändert', () => {
    const r = capPostsForPhones(list(3), 'newest', 3)(1);
    expect(ids(r)).toEqual([1, 2, 3]);
    expect(r.omitted).toBe(0);
  });

  it('behält bei zeitlicher Reihenfolge die neuesten, in ihrer Reihenfolge', () => {
    const r = capPostsForPhones(list(5), 'newest', 2)(1);
    expect(ids(r)).toEqual([4, 5]);
    expect(r.omitted).toBe(3);
  });

  it('behält bei Rangfolge die vordersten', () => {
    const r = capPostsForPhones(list(5), 'top', 2)(1);
    expect(ids(r)).toEqual([1, 2]);
    expect(r.omitted).toBe(3);
  });

  it('nimmt eigene Beiträge außerhalb der Grenze an ihrer Stelle mit und zählt sie nicht als ausgelassen', () => {
    // Person 7 hat Beitrag 1 und 3 geschrieben
    const posts = list(5, (i) => (i === 0 || i === 2 ? 7 : 100 + i));
    const newest = capPostsForPhones(posts, 'newest', 2)(7);
    expect(ids(newest)).toEqual([1, 3, 4, 5]);
    expect(newest.omitted).toBe(1);
    const top = capPostsForPhones(
      list(5, (i) => (i === 3 ? 7 : 100 + i)),
      'top',
      2,
    )(7);
    expect(ids(top)).toEqual([1, 2, 4]);
    expect(top.omitted).toBe(2);
  });

  it('verdoppelt eigene Beiträge innerhalb der Grenze nicht', () => {
    const r = capPostsForPhones(
      list(5, (i) => (i === 4 ? 7 : 100 + i)),
      'newest',
      2,
    )(7);
    expect(ids(r)).toEqual([4, 5]);
    expect(r.omitted).toBe(3);
  });

  it('gibt anderen Personen fremde ältere Beiträge nicht mit', () => {
    const cap = capPostsForPhones(
      list(5, (i) => (i === 0 ? 7 : 100 + i)),
      'newest',
      2,
    );
    expect(ids(cap(8))).toEqual([4, 5]);
  });

  it('Karten der Moderation gehören niemandem', () => {
    const r = capPostsForPhones(
      list(4, () => null),
      'newest',
      2,
    )(0);
    expect(ids(r)).toEqual([3, 4]);
    expect(r.omitted).toBe(2);
  });
});
