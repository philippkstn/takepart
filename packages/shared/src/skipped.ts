/**
 * Ausgeblendete Folien (wie „Folie ausblenden“ in PowerPoint/Google Slides): Blättern
 * überspringt sie, gezielt aufrufen geht weiter. Sind alle ausgeblendet, zählt keine
 * als ausgeblendet – sonst ließe sich die Präsentation gar nicht vorführen.
 */

/** Sichtbare Folien in Reihenfolge (alle, wenn sonst keine bliebe) */
function visibleOf(slideIds: number[], skipped: ReadonlySet<number>): number[] {
  const visible = slideIds.filter((id) => !skipped.has(id));
  return visible.length > 0 ? visible : slideIds;
}

/** Ziel eines Schritts vor/zurück; bleibt stehen, wenn in der Richtung keine sichtbare Folie mehr kommt */
export function stepSlide(slideIds: number[], current: number | null, delta: 1 | -1, skipped: ReadonlySet<number>): number | null {
  const visible = visibleOf(slideIds, skipped);
  const index = current === null ? -1 : slideIds.indexOf(current);
  if (index === -1) return visible[0] ?? null;
  const ahead = delta === 1 ? slideIds.slice(index + 1) : slideIds.slice(0, index).reverse();
  return ahead.find((id) => visible.includes(id)) ?? current;
}

/** Erste bzw. letzte sichtbare Folie (Pos1/Ende, Start einer Durchführung) */
export function edgeSlide(slideIds: number[], edge: 'first' | 'last', skipped: ReadonlySet<number>): number | null {
  const visible = visibleOf(slideIds, skipped);
  return (edge === 'first' ? visible[0] : visible.at(-1)) ?? null;
}
