import { describe, expect, it } from 'vitest';
import { edgeSlide, stepSlide } from './skipped.ts';

// Folien 1–5, ausgeblendet je Fall
const ids = [1, 2, 3, 4, 5];
const hidden = (...h: number[]) => new Set(h);

describe('stepSlide – Blättern überspringt ausgeblendete Folien', () => {
  it('überspringt eine ausgeblendete Folie vorwärts und zurück', () => {
    expect(stepSlide(ids, 2, 1, hidden(3))).toBe(4);
    expect(stepSlide(ids, 4, -1, hidden(3))).toBe(2);
  });

  it('überspringt mehrere ausgeblendete hintereinander', () => {
    expect(stepSlide(ids, 1, 1, hidden(2, 3, 4))).toBe(5);
  });

  it('bleibt stehen, wenn danach nur noch ausgeblendete kommen', () => {
    expect(stepSlide(ids, 3, 1, hidden(4, 5))).toBe(3);
    expect(stepSlide(ids, 3, -1, hidden(1, 2))).toBe(3);
  });

  it('kommt von einer gezielt aufgerufenen ausgeblendeten Folie weiter', () => {
    expect(stepSlide(ids, 3, 1, hidden(3))).toBe(4);
    expect(stepSlide(ids, 3, -1, hidden(3))).toBe(2);
  });

  it('bleibt auf einer ausgeblendeten Folie, wenn in der Richtung nichts Sichtbares kommt', () => {
    expect(stepSlide(ids, 5, 1, hidden(5))).toBe(5);
  });

  it('startet ohne aktuelle Folie bei der ersten sichtbaren', () => {
    expect(stepSlide(ids, null, 1, hidden(1, 2))).toBe(3);
    expect(stepSlide(ids, null, -1, hidden(1))).toBe(2);
  });

  it('gelöschte aktuelle Folie: weiter bei der ersten sichtbaren', () => {
    expect(stepSlide(ids, 99, 1, hidden(1))).toBe(2);
  });

  it('alle ausgeblendet: verhält sich, als wäre keine ausgeblendet', () => {
    expect(stepSlide(ids, 2, 1, hidden(1, 2, 3, 4, 5))).toBe(3);
    expect(stepSlide(ids, null, 1, hidden(1, 2, 3, 4, 5))).toBe(1);
  });

  it('leere Präsentation: keine Folie', () => {
    expect(stepSlide([], null, 1, hidden())).toBeNull();
  });

  it('ignoriert ausgeblendete IDs, die es nicht (mehr) gibt', () => {
    expect(stepSlide(ids, 1, 1, hidden(42))).toBe(2);
  });
});

describe('edgeSlide – Pos1/Ende und Start einer Durchführung', () => {
  it('erste und letzte sichtbare Folie', () => {
    expect(edgeSlide(ids, 'first', hidden(1))).toBe(2);
    expect(edgeSlide(ids, 'last', hidden(4, 5))).toBe(3);
  });

  it('alle ausgeblendet: erste bzw. letzte überhaupt', () => {
    expect(edgeSlide(ids, 'first', hidden(1, 2, 3, 4, 5))).toBe(1);
    expect(edgeSlide(ids, 'last', hidden(1, 2, 3, 4, 5))).toBe(5);
  });

  it('leere Präsentation: keine Folie', () => {
    expect(edgeSlide([], 'first', hidden())).toBeNull();
  });
});
