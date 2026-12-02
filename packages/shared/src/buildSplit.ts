/*
 * Abdeckungen für Gruppen zuschneiden.
 *
 * Eine Animation kann eine ganze Gruppe einblenden. Ihr Rahmen umschließt alle
 * Kinder – liegen die weit auseinander (Karte rechts außen plus Klammer unter
 * allen anderen Karten), überdeckt der Rahmen fremde, längst sichtbare Elemente.
 * Dann deckt eine Abdeckung je Kind ab (bei Untergruppen wieder nur so fein wie
 * nötig). Zusätzlich die fremden Elemente in der Nähe: An ihnen vorbei wird die
 * Abdeckfarbe gemessen (`fitBuildBox`).
 */
import type { FitBox } from './buildFit.ts';

/** Element einer Folie (relativ 0…1) mit den IDs seiner Kinder (nur Gruppen haben welche) */
export interface ShapeNode extends FitBox {
  id: string;
  children: string[];
}

/** Toleranz gegen Rundung: bloßes Aneinanderstoßen gilt nicht als Überlappen */
const EPS = 1e-4;

/** Anteil eines fremden Elements, der unter dem Rahmen liegen muss, damit er es überdeckt (bloßes Streifen am Rand zählt nicht) */
const COVERED_SHARE = 0.25;

/** Liegt `b` zu einem nennenswerten Teil unter `a`? Linien ohne Höhe/Breite zählen mit ihrer Länge. */
const covers = (a: FitBox, b: FitBox) => {
  const bw = Math.max(b.w, 2 * EPS);
  const bh = Math.max(b.h, 2 * EPS);
  const bx = b.x + b.w / 2 - bw / 2;
  const by = b.y + b.h / 2 - bh / 2;
  const iw = Math.min(a.x + a.w, bx + bw) - Math.max(a.x, bx);
  const ih = Math.min(a.y + a.h, by + bh) - Math.max(a.y, by);
  return iw > EPS && ih > EPS && iw * ih >= COVERED_SHARE * bw * bh;
};

const contains = (outer: FitBox, inner: FitBox) =>
  outer.x <= inner.x + EPS &&
  outer.y <= inner.y + EPS &&
  outer.x + outer.w >= inner.x + inner.w - EPS &&
  outer.y + outer.h >= inner.y + inner.h - EPS;

/**
 * Stücke, die für das Ziel `target` abgedeckt werden (IDs, in Reihenfolge der
 * Kinder), und die fremden Elemente daneben. Fremd sind Einzelelemente
 * (keine Gruppenrahmen) außerhalb des Ziels, die es nicht ganz umschließen –
 * ein Hintergrund liegt ja hinter dem Ziel und bleibt beim Abdecken sichtbar.
 */
export function coverPieces(nodes: Map<string, ShapeNode>, target: string): { pieces: string[]; neighbors: FitBox[] } {
  const root = nodes.get(target);
  if (!root) return { pieces: [], neighbors: [] };
  const own = new Set<string>();
  const mark = (id: string) => {
    if (own.has(id)) return;
    own.add(id);
    for (const c of nodes.get(id)?.children ?? []) mark(c);
  };
  mark(target);
  const neighbors = [...nodes.values()].filter((n) => !own.has(n.id) && n.children.length === 0 && !contains(n, root));

  const split = (id: string): string[] => {
    const node = nodes.get(id);
    if (!node) return [];
    const kids = node.children.filter((c) => nodes.has(c));
    if (kids.length === 0 || !neighbors.some((n) => covers(node, n))) return [id];
    const parts = kids.flatMap(split);
    // Was ganz in einem anderen Stück liegt (Symbol auf seiner Karte), deckt dieses mit ab
    return parts.filter(
      (p, i) =>
        !parts.some((q, j) => j !== i && contains(nodes.get(q)!, nodes.get(p)!) && (!contains(nodes.get(p)!, nodes.get(q)!) || j < i)),
    );
  };
  return { pieces: split(target), neighbors: neighbors.map(({ x, y, w, h }) => ({ x, y, w, h })) };
}
