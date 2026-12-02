import { describe, expect, it } from 'vitest';
import { coverPieces, type ShapeNode } from './buildSplit.ts';

/** Knoten aus [id, x, y, w, h, Kinder] */
function tree(...list: [string, number, number, number, number, string[]?][]): Map<string, ShapeNode> {
  return new Map(list.map(([id, x, y, w, h, children = []]) => [id, { id, x, y, w, h, children }]));
}

describe('Abdeckung einer Gruppe', () => {
  it('teilt eine weit gestreute Gruppe auf, deren Rahmen fremde Elemente überdeckt', () => {
    // Karte 1 links, Gruppe aus Karte 2 rechts und Linie darunter – ihr Rahmen läge über Karte 1
    const nodes = tree(
      ['karte1', 0.1, 0.3, 0.2, 0.3],
      ['g', 0.15, 0.3, 0.75, 0.4, ['karte2', 'linie']],
      ['karte2', 0.7, 0.3, 0.2, 0.3],
      ['linie', 0.15, 0.68, 0.75, 0.01],
    );
    expect(coverPieces(nodes, 'g').pieces).toEqual(['karte2', 'linie']);
  });

  it('teilt verschachtelte Gruppen nur so weit wie nötig', () => {
    const nodes = tree(
      ['fremd', 0.1, 0.1, 0.1, 0.1],
      ['g', 0.05, 0.05, 0.9, 0.5, ['innen', 'text']],
      ['innen', 0.5, 0.05, 0.4, 0.3, ['a', 'b']],
      ['a', 0.5, 0.05, 0.2, 0.3],
      ['b', 0.7, 0.05, 0.2, 0.3],
      ['text', 0.05, 0.4, 0.9, 0.15],
    );
    expect(coverPieces(nodes, 'g').pieces).toEqual(['innen', 'text']);
  });

  it('bleibt ein Stück, wenn nichts Fremdes darunter liegt', () => {
    const nodes = tree(
      ['g', 0.2, 0.2, 0.3, 0.3, ['a', 'b']],
      ['a', 0.2, 0.2, 0.1, 0.1],
      ['b', 0.4, 0.4, 0.1, 0.1],
      ['weg', 0.6, 0.2, 0.1, 0.1],
    );
    expect(coverPieces(nodes, 'g').pieces).toEqual(['g']);
  });

  it('lässt sich von Hintergründen nicht stören, die das Element ganz umschließen', () => {
    const nodes = tree(
      ['hintergrund', 0, 0, 1, 1],
      ['g', 0.2, 0.2, 0.3, 0.3, ['a', 'b']],
      ['a', 0.2, 0.2, 0.1, 0.1],
      ['b', 0.4, 0.4, 0.1, 0.1],
    );
    const result = coverPieces(nodes, 'g');
    expect(result.pieces).toEqual(['g']);
    expect(result.neighbors).toEqual([]);
  });

  it('bleibt ganz, wenn Nachbarn den Rahmen nur am Rand streifen', () => {
    // Karten nebeneinander, die Gruppe der zweiten (Pluszeichen + Karte) ragt 0,002 in die erste
    const nodes = tree(
      ['karte1', 0.08, 0.33, 0.249, 0.387],
      ['g', 0.327, 0.332, 0.298, 0.387, ['plus', 'karte2']],
      ['plus', 0.327, 0.486, 0.051, 0.084],
      ['karte2', 0.377, 0.332, 0.249, 0.387],
    );
    expect(coverPieces(nodes, 'g').pieces).toEqual(['g']);
  });

  it('lässt Stücke weg, die ganz in einem anderen Stück liegen', () => {
    // Fremde Karte unter dem Rahmen; die Karte der Gruppe enthält Symbol und Text
    const nodes = tree(
      ['fremd', 0.1, 0.1, 0.2, 0.3],
      ['g', 0.1, 0.1, 0.8, 0.3, ['karte', 'symbol', 'text']],
      ['karte', 0.6, 0.1, 0.3, 0.3],
      ['symbol', 0.62, 0.12, 0.05, 0.05],
      ['text', 0.62, 0.2, 0.2, 0.1],
    );
    expect(coverPieces(nodes, 'g').pieces).toEqual(['karte']);
  });

  it('teilt einzelne Elemente nie, auch wenn sie überlappen', () => {
    const nodes = tree(['a', 0.1, 0.1, 0.3, 0.3], ['b', 0.2, 0.2, 0.3, 0.3]);
    expect(coverPieces(nodes, 'b').pieces).toEqual(['b']);
  });

  it('zählt bloßes Aneinanderstoßen nicht als Überdecken', () => {
    const nodes = tree(
      ['links', 0.1, 0.1, 0.2, 0.2],
      ['g', 0.3, 0.1, 0.2, 0.2, ['a', 'b']],
      ['a', 0.3, 0.1, 0.1, 0.1],
      ['b', 0.4, 0.2, 0.1, 0.1],
    );
    expect(coverPieces(nodes, 'g').pieces).toEqual(['g']);
  });
});

describe('Nachbarn für die Farbmessung', () => {
  it('nennt fremde Elemente, aber nicht die eigenen und keine Gruppenrahmen', () => {
    const nodes = tree(
      ['saeule3', 0.25, 0.5, 0.09, 0.3],
      ['g4', 0.35, 0.4, 0.09, 0.4, ['saeule4', 'text4']],
      ['saeule4', 0.35, 0.4, 0.09, 0.35],
      ['text4', 0.35, 0.77, 0.09, 0.03],
      ['g5', 0.44, 0.3, 0.09, 0.5, ['saeule5']],
      ['saeule5', 0.44, 0.3, 0.09, 0.45],
    );
    const ids = coverPieces(nodes, 'g4').neighbors.map((b) => b.x);
    expect(ids.sort()).toEqual([0.25, 0.44]);
  });
});
