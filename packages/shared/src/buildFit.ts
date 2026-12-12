/*
 * Abdeckungen für Aufbau-Animationen an das gerenderte Folienbild anpassen.
 *
 * Die Position eines Elements kommt aus der PPTX (`a:xfrm`). Was tatsächlich
 * gezeichnet wird, kann darüber hinausragen: Text, der aus seinem Kasten läuft,
 * Schatten, gedrehte Elemente, Kantenglättung. Eine Abdeckung genau auf der Box
 * lässt solche Ränder vor dem Aufdecken durchscheinen. Deshalb wird beim Import
 * auf dem unkomprimierten Bild je Seite nachgesehen, ob direkt außerhalb der Box
 * noch „Tinte“ liegt, und die Box so weit vergrößert, bis der Rand sauber ist –
 * aber nur in engen Grenzen: Endet die Tinte nicht bald, ist es ein Nachbar
 * oder ein Bild, und die Seite bleibt, wie sie war (sonst verdeckte die
 * Abdeckung schon sichtbare Inhalte). Danach ein kleiner fester Zuschlag gegen
 * Kompressionsartefakte (WebP/JPEG) rund um kontrastreiche Kanten.
 */

/** Pixeldaten wie `ImageData` (RGBA, zeilenweise) */
export interface Pixels {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

/** Bereich relativ zur Folie (0…1) */
export interface FitBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Abweichung (je Kanal, 0–255) ab der ein Pixel als Tinte statt Hintergrund gilt */
const INK = 48;
/** Anteil Tinte auf einer Randlinie, ab dem sie als nicht sauber gilt */
const DIRTY_SHARE = 0.02;
/** Höchstens so weit (Anteil der Breite bzw. Höhe) wächst eine Seite */
const MAX_GROW_X = 0.015;
const MAX_GROW_Y = 0.02;
/** Fester Zuschlag gegen Kompressionsartefakte: 4 px bei 1920 px Breite */
const OUTSET = 4 / 1920;
/** Mindestanteil des Messrings außerhalb der Nachbarn */
const MIN_FREE_RING = 0.25;

type Rgb = [number, number, number];

function pixel(px: Pixels, x: number, y: number): Rgb | null {
  if (x < 0 || y < 0 || x >= px.width || y >= px.height) return null;
  const i = (y * px.width + x) * 4;
  return [px.data[i]!, px.data[i + 1]!, px.data[i + 2]!];
}

/**
 * Median-Farbe und Streuung auf einem Ring (Pixelkoordinaten, inklusive).
 * Streuung = Spannweite ohne die äußersten 10 %, damit einzelne Linien nicht stören.
 */
export function ringColor(
  px: Pixels,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  /** Nachbarn (relativ): Punkte darin zählen nicht – außer es bliebe kaum etwas übrig */
  avoid: FitBox[] = [],
): { fill: string; rgb: Rgb; spread: number } {
  const ch: [number[], number[], number[]] = [[], [], []];
  const all: [number[], number[], number[]] = [[], [], []];
  const inAvoid = (x: number, y: number) =>
    avoid.some((a) => x >= a.x * px.width && x < (a.x + a.w) * px.width && y >= a.y * px.height && y < (a.y + a.h) * px.height);
  const take = (x: number, y: number) => {
    const p = pixel(px, x, y);
    if (!p) return;
    for (const c of [0, 1, 2] as const) all[c].push(p[c]);
    if (inAvoid(x, y)) return;
    for (const c of [0, 1, 2] as const) ch[c].push(p[c]);
  };
  // Gleichmäßiger Abstand entlang des ganzen Rings, damit kurze Seiten nicht überwiegen
  const step = Math.max(1, Math.round((2 * (x1 - x0) + 2 * (y1 - y0)) / 240));
  for (let x = x0; x <= x1; x += step) {
    take(x, y0);
    take(x, y1);
  }
  for (let y = y0 + step; y < y1; y += step) {
    take(x0, y);
    take(x1, y);
  }
  // Liegt der Ring fast ganz in Nachbarn, ist der Rest kein verlässlicher Hintergrund
  const samples = ch[0].length >= all[0].length * MIN_FREE_RING ? ch : all;
  if (samples[0].length === 0) return { fill: '#ffffff', rgb: [255, 255, 255], spread: 0 };
  const sorted = samples.map((v) => v.sort((a, b) => a - b));
  const at = (v: number[], q: number) => v[Math.min(v.length - 1, Math.floor(v.length * q))]!;
  const spread = Math.max(...sorted.map((v) => at(v, 0.9) - at(v, 0.1)));
  const rgb = sorted.map((v) => at(v, 0.5)) as Rgb;
  return { fill: '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join(''), rgb, spread };
}

/**
 * Box an das Bild anpassen und Abdeckfarbe messen. Liefert die angepasste Box
 * (relativ), die Farbe und die Streuung der Umgebung (zu groß = Foto/Verlauf,
 * dann lässt sich das Element nicht sauber abdecken).
 */
export function fitBuildBox(
  px: Pixels,
  box: FitBox,
  /**
   * Andere Elemente der Folie in der Nähe (relativ, aus der PPTX): Stehen sie
   * dicht daneben, fiele der Messring sonst in sie hinein – Farbe und Streuung
   * kämen vom Nachbarn statt vom Hintergrund.
   */
  avoid: FitBox[] = [],
): { box: FitBox; fill: string; spread: number } {
  const W = px.width;
  const H = px.height;
  const orig = {
    l: Math.round(box.x * W),
    t: Math.round(box.y * H),
    r: Math.round((box.x + box.w) * W) - 1,
    b: Math.round((box.y + box.h) * H) - 1,
  };
  // Hintergrundfarbe aus einem Ring knapp außerhalb – Median, Tinte stört bis knapp 50 %
  const bg = ringColor(px, orig.l - 3, orig.t - 3, orig.r + 3, orig.b + 3, avoid).rgb;
  const isInk = (x: number, y: number) => {
    const p = pixel(px, x, y);
    return !!p && Math.max(Math.abs(p[0] - bg[0]), Math.abs(p[1] - bg[1]), Math.abs(p[2] - bg[2])) > INK;
  };
  const dirtyCol = (x: number, t: number, b: number) => {
    if (x < 0 || x >= W) return false;
    let n = 0;
    for (let y = Math.max(0, t); y <= Math.min(H - 1, b); y++) if (isInk(x, y)) n++;
    return n > Math.max(0, (b - t + 1) * DIRTY_SHARE);
  };
  const dirtyRow = (y: number, l: number, r: number) => {
    if (y < 0 || y >= H) return false;
    let n = 0;
    for (let x = Math.max(0, l); x <= Math.min(W - 1, r); x++) if (isInk(x, y)) n++;
    return n > Math.max(0, (r - l + 1) * DIRTY_SHARE);
  };

  const maxX = Math.max(2, Math.round(W * MAX_GROW_X));
  const maxY = Math.max(2, Math.round(H * MAX_GROW_Y));
  const cur = { ...orig };
  type Side = 'l' | 't' | 'r' | 'b';
  const stuck: Record<Side, boolean> = { l: false, t: false, r: false, b: false };
  // Außen liegende Linie je Seite und Wachstumsrichtung (links/oben nach außen = kleiner)
  const dirty: Record<Side, () => boolean> = {
    l: () => dirtyCol(cur.l - 1, cur.t, cur.b),
    r: () => dirtyCol(cur.r + 1, cur.t, cur.b),
    t: () => dirtyRow(cur.t - 1, cur.l, cur.r),
    b: () => dirtyRow(cur.b + 1, cur.l, cur.r),
  };
  const dir: Record<Side, number> = { l: -1, t: -1, r: 1, b: 1 };
  const cap: Record<Side, number> = { l: maxX, r: maxX, t: maxY, b: maxY };
  for (let changed = true; changed;) {
    changed = false;
    for (const side of ['l', 'r', 't', 'b'] as const) {
      if (stuck[side] || !dirty[side]()) continue;
      const next = cur[side] + 2 * dir[side];
      if (Math.abs(next - orig[side]) > cap[side]) {
        // Tinte endet nicht bald: Nachbar oder Bild – diese Seite bleibt, wie sie war
        stuck[side] = true;
        cur[side] = orig[side];
      } else {
        cur[side] = next;
        changed = true;
      }
    }
  }

  const ox = Math.round(OUTSET * W);
  const oy = Math.round(OUTSET * W);
  const l = Math.max(0, cur.l - ox);
  const t = Math.max(0, cur.t - oy);
  const r = Math.min(W - 1, cur.r + ox);
  const b = Math.min(H - 1, cur.b + oy);
  const ring = ringColor(px, l - 3, t - 3, r + 3, b + 3, avoid);
  return { box: { x: l / W, y: t / H, w: (r - l + 1) / W, h: (b - t + 1) / H }, fill: ring.fill, spread: ring.spread };
}

/**
 * Umschließendes Rechteck eines um seine Mitte gedrehten Rechtecks
 * (`rot` in Grad; Koordinaten in einer gemeinsamen Einheit, z. B. EMU).
 */
export function rotatedBounds(x: number, y: number, w: number, h: number, rot: number): { x: number; y: number; w: number; h: number } {
  const a = (rot * Math.PI) / 180;
  const cos = Math.abs(Math.cos(a));
  const sin = Math.abs(Math.sin(a));
  const bw = w * cos + h * sin;
  const bh = w * sin + h * cos;
  return { x: x + w / 2 - bw / 2, y: y + h / 2 - bh / 2, w: bw, h: bh };
}

/** Geometrie eines Elements aus `a:xfrm` und `a:prstGeom` (Anpassungswerte in 1/100 000) */
export interface ShapeGeometry {
  /** Drehung in Grad (im Uhrzeigersinn) */
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** `prstGeom@prst`, z. B. `curvedConnector3` */
  prst?: string | null;
  /** `adj1`, `adj2`, … – fehlende gelten als 50 000 */
  adj?: (number | undefined)[];
}

/**
 * Umschließendes Rechteck eines Elements auf der Folie. Gebogene und geknickte
 * Verbinder (`bentConnector3–5`, `curvedConnector3–5`) wölben sich über ihre
 * Anpassungswerte weit aus dem Rahmen hinaus – Google Slides speichert einen Bogen
 * zwischen zwei Boxen als 600 EMU schmalen, gedrehten Rahmen mit `adj1` = -39 687 500.
 * Gedreht wird wie in PowerPoint um die Mitte des Rahmens, gespiegelt davor.
 */
export function shapeBounds(x: number, y: number, w: number, h: number, g: ShapeGeometry): { x: number; y: number; w: number; h: number } {
  const adj = (i: number) => (g.adj?.[i] ?? 50000) / 100000;
  let [x0, x1, y0, y1] = [0, w, 0, h];
  const m = /^(bent|curved)Connector([345])$/.exec(g.prst ?? '');
  if (m) {
    const n = Number(m[2]);
    const xs = n === 5 ? [adj(0) * w, adj(2) * w] : [adj(0) * w];
    const ys = n >= 4 ? [adj(1) * h] : [];
    x0 = Math.min(x0, ...xs);
    x1 = Math.max(x1, ...xs);
    y0 = Math.min(y0, ...ys);
    y1 = Math.max(y1, ...ys);
  }
  if (g.flipH) [x0, x1] = [w - x1, w - x0];
  if (g.flipV) [y0, y1] = [h - y1, h - y0];
  const a = ((g.rot ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const [cx, cy] = [w / 2, h / 2];
  const pts = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ].map(([px, py]) => {
    const [dx, dy] = [px! - cx, py! - cy];
    return [x + cx + dx * cos - dy * sin, y + cy + dx * sin + dy * cos] as const;
  });
  const left = Math.min(...pts.map((p) => p[0]));
  const top = Math.min(...pts.map((p) => p[1]));
  return { x: left, y: top, w: Math.max(...pts.map((p) => p[0])) - left, h: Math.max(...pts.map((p) => p[1])) - top };
}

/**
 * Abdeckung an Formen zurückschneiden, die sichtbar bleiben sollen – etwa die
 * Boxen, die ein Pfeil verbindet: Seine Spitze endet auf ihrer Kante, die Zugabe
 * gegen Kantenglättung würde sonst ihre Kontur bis zum Klick abdecken. Je Form
 * wird an der Seite mit dem schmalsten Überlapp gekürzt; liegt die Form ganz
 * innerhalb oder bliebe weniger als die Hälfte übrig, bleibt die Abdeckung.
 */
export function trimToKept(region: FitBox, kept: readonly FitBox[]): FitBox {
  let { x, y, w, h } = region;
  for (const k of kept) {
    const [r, b, kr, kb] = [x + w, y + h, k.x + k.w, k.y + k.h];
    if (k.x >= r || kr <= x || k.y >= b || kb <= y) continue;
    const cuts: { cost: number; apply: () => void; rest: number; full: number }[] = [];
    if (k.y <= y && kb < b) cuts.push({ cost: kb - y, rest: b - kb, full: h, apply: () => ((h = b - kb), (y = kb)) });
    if (k.y > y && kb >= b) cuts.push({ cost: b - k.y, rest: k.y - y, full: h, apply: () => (h = k.y - y) });
    if (k.x <= x && kr < r) cuts.push({ cost: kr - x, rest: r - kr, full: w, apply: () => ((w = r - kr), (x = kr)) });
    if (k.x > x && kr >= r) cuts.push({ cost: r - k.x, rest: k.x - x, full: w, apply: () => (w = k.x - x) });
    const best = cuts.filter((c) => c.rest >= c.full / 2).sort((a, c) => a.cost - c.cost)[0];
    best?.apply();
  }
  return { x, y, w, h };
}
