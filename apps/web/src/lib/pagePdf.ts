import { placedImagesToPdf, type PlacedPage } from './imagePdf.ts';

/*
 * Seiten direkt als PDF-Datei – ohne Druckdialog und ohne PDF-Software auf dem Server
 * (Fotoprotokoll, Folien-Freigabe). Jede Seite (`section`, wie beim Drucken je eine Seite) wird
 * im Browser gerendert: Kopie samt aller Stylesheets, Schriften und Bilder als SVG
 * (`foreignObject`) → Canvas → JPEG, daraus ein PDF in A4 hoch. Lange Seiten werden dort
 * umbrochen, wo im Mess-Rahmen kein Element kleiner als eine Seite und keine Textzeile liegt;
 * Spalten nebeneinander ohne gemeinsame Lücke bekommen einen Treppenschnitt (`stairCut`).
 * Erst wenn das nicht geht: Textzeilen/Bilder, dann eine gleichfarbige Bildzeile (`quietRow`).
 * Mit `pack` teilen sich kurze Seiten eine PDF-Seite – so stehen zwei Folien (16:9) untereinander.
 * Sprungmarken (`a[href^="#"]`, Inhaltsverzeichnis) bleiben als Links im PDF anklickbar.
 * Der Text ist im PDF nicht markierbar – dafür bleibt „Drucken“ als zweiter Weg.
 * Druckregeln der Seite spiegelt sie als `.is-pdf` an der Wurzel (`@media print` greift hier nicht).
 */

/** A4 hoch in Punkt, Rand 12 mm wie beim Drucken */
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 34;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const CONTENT_H = PAGE_H - 2 * MARGIN;
/** Breite in CSS-Pixeln wie beim Drucken (96 px je Zoll) – Umbrüche und Schriftgröße wie im Druck */
const CSS_W = Math.round((CONTENT_W / 72) * 96);
/** Pixel je CSS-Pixel: scharf genug zum Lesen und Zoomen, Datei bleibt handlich */
const SCALE = 2;
/** Höchstens so viel Seite darf beim Suchen einer ruhigen Zeile verloren gehen */
const MAX_BREAK_SEARCH = 0.3;

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('Lesen fehlgeschlagen'));
    reader.readAsDataURL(blob);
  });
}

/** Dateien (Schriften, Bilder) als data-URL – im SVG-Bild lädt der Browser nichts nach */
function inliner() {
  const cache = new Map<string, Promise<string | null>>();
  return (url: string): Promise<string | null> => {
    const absolute = new URL(url, location.href).href;
    if (absolute.startsWith('data:')) return Promise.resolve(absolute);
    let hit = cache.get(absolute);
    if (!hit) {
      hit = fetch(absolute, { credentials: 'same-origin' })
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => (blob ? blobToDataUrl(blob) : null))
        .catch(() => null);
      cache.set(absolute, hit);
    }
    return hit;
  };
}

/** Alle Regeln der Seite als Text, Schriften eingebettet; Animationen aus (sonst fehlt Eingeblendetes) */
async function pageCss(inline: (url: string) => Promise<string | null>): Promise<string> {
  const chunks: string[] = [];
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // fremde Stylesheets gibt es nicht, aber sicher ist sicher
    }
    const base = sheet.href ?? location.href;
    for (const rule of rules) {
      let text = rule.cssText;
      if (rule instanceof CSSFontFaceRule) {
        const urls = [...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)];
        for (const [match, url] of urls) {
          const data = await inline(new URL(url!, base).href);
          if (data) text = text.replace(match, `url("${data}")`);
        }
      }
      chunks.push(text);
    }
  }
  chunks.push(
    '*, *::before, *::after { animation: none !important; transition: none !important; }',
    '.no-print { display: none !important; }',
  );
  return chunks.join('\n');
}

/** Rendert ein SVG-Dokument als Bild (data-URL) – wartet, bis es dekodiert ist */
async function svgImage(svg: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'sync';
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  return img;
}

/** Lücke zwischen zwei Abschnitten auf derselben Seite (CSS-Pixel), in der Mitte eine feine Linie */
const PACK_GAP = 28;

/** Erste ruhige Zeile von unten (alle Spalten gleichfarbig) – Rückfall, wenn das DOM keine Kante bietet */
function quietRow(ctx: CanvasRenderingContext2D, width: number, height: number): number {
  const lowest = Math.floor(height * (1 - MAX_BREAK_SEARCH));
  const { data } = ctx.getImageData(0, lowest, width, height - lowest);
  for (let y = height - lowest - 1; y > 0; y--) {
    const row = y * width * 4;
    const r = data[row]!;
    const g = data[row + 1]!;
    const b = data[row + 2]!;
    let quiet = true;
    for (let x = 1; x < width; x++) {
      const i = row + x * 4;
      if (Math.abs(data[i]! - r) + Math.abs(data[i + 1]! - g) + Math.abs(data[i + 2]! - b) > 12) {
        quiet = false;
        break;
      }
    }
    if (quiet) return lowest + y;
  }
  return height;
}

type Span = [top: number, bottom: number];

/** Unteilbares Stück einer Seite in CSS-Pixeln ab ihrer linken oberen Ecke */
interface Atom {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** auch im groben Rückfall unteilbar (Textzeile, Bild, Tabellenzeile …) */
  firm: boolean;
}

/** Überlappende Bereiche zusammenfassen (sortiert nach Anfang) */
function merge(spans: Span[]): Span[] {
  const sorted = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a < last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Unteilbare Stücke einer Seite, gemessen im Rahmen: jedes Element kleiner als eine Seite
 * (Karte, Spalte, Gruppe, Balken …) und jede Textzeile. `firm` sind nur Textzeilen,
 * Bilder/Grafiken, Tabellenzeilen, Listeneinträge und `break-inside: avoid`.
 */
function atomsOf(section: HTMLElement, box: DOMRect, pageH: number): Atom[] {
  const atoms: Atom[] = [];
  // 1 px Luft: Rahmen und Kantenglättung bleiben ganz auf einer Seite
  const atom = (r: DOMRect, firm: boolean) =>
    atoms.push({ x0: r.left - box.left, x1: r.right - box.left, y0: r.top - box.top - 1, y1: r.bottom - box.top + 1, firm });
  const view = section.ownerDocument.defaultView!;
  for (const el of section.querySelectorAll<Element>('*')) {
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.width <= 0) continue;
    if (r.height >= pageH) {
      // Zu groß für eine Seite (Spalte, Gruppe): nur Ober- und Unterkante samt Innenabstand
      // bleiben ganz – sonst stünde ein Streifen Fläche mit runden Ecken allein auf der Seite
      const css = view.getComputedStyle(el);
      // … oben mit dem ersten Kind: Eine Überschrift steht nie getrennt von ihrer Karte
      const first = el.firstElementChild?.getBoundingClientRect();
      const lead = first && first.height > 0 && first.height < pageH / 4 ? first.bottom - r.top : 0;
      const head = Math.max(parseFloat(css.borderTopWidth) + parseFloat(css.paddingTop), lead);
      const foot = parseFloat(css.borderBottomWidth) + parseFloat(css.paddingBottom);
      if (head > 0 && el !== section) atom(new DOMRect(r.left, r.top, r.width, head), false);
      if (foot > 0) atom(new DOMRect(r.left, r.bottom - foot, r.width, foot), false);
      continue;
    }
    const tag = el.localName;
    // Lange Absätze (Aufgabe je Gruppe) brechen zwischen ihren Zeilen um – die Zeilen zählen einzeln
    if (tag === 'p' && r.height > pageH / 4) continue;
    const firm =
      tag === 'img' || tag === 'svg' || tag === 'canvas' || tag === 'video' || tag === 'tr' || tag === 'li' ||
      /avoid/.test(view.getComputedStyle(el).breakInside);
    atom(r, firm);
  }
  const walker = section.ownerDocument.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  const range = section.ownerDocument.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.height > 0 && r.width > 0) atom(r, true);
  }
  return atoms;
}

/** Tiefste Stelle ≤ `limit`, die keinen Bereich schneidet – oder null, wenn sie über `min` läge */
function safeCut(spans: Span[], limit: number, min: number): number | null {
  let y = limit;
  for (let i = spans.length - 1; i >= 0; i--) {
    const [a, b] = spans[i]!;
    if (a >= y) continue;
    if (b > y) y = a;
    break;
  }
  return y >= min ? y : null;
}

/**
 * Übermalung beim Treppenschnitt: Bereich `x0…x1` × `y0…y1` bekommt die Bildzeile `row`
 * gestreckt – eine Zeile aus der Lücke über dem Schnitt, also der Hintergrund (Spaltenfläche).
 */
interface Mask {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  row: number;
}

/**
 * Treppenschnitt für Spalten nebeneinander, die keine gemeinsame Lücke haben: Jeder Streifen
 * (x-Bereich der Stücke, die über `limit` hinausragen) endet über seinem obersten solchen Stück,
 * der Rest der Breite bei `limit`. Die Seite zeigt je Streifen nur bis zu seinem Schnitt, die
 * nächste beginnt beim höchsten Schnitt und übermalt, was schon auf dieser stand.
 * Null, wenn ein Streifen höher als `min` enden müsste.
 */
function stairCut(
  atoms: Atom[],
  width: number,
  limit: number,
  min: number,
): { end: number; start: number; here: Mask[]; next: Mask[] } | null {
  const overlaps = (a: { x0: number; x1: number }, b: { x0: number; x1: number }) => a.x0 < b.x1 && a.x1 > b.x0;
  // Nur Stücke rund um den Bereich, in dem geschnitten werden darf
  const reach = limit - min + 16;
  atoms = atoms.filter((a) => a.y1 > min - reach && a.y0 < limit + reach);
  let bands: { x0: number; x1: number; cut: number }[] = atoms
    .filter((a) => a.y0 < limit && a.y1 > limit)
    .map((a) => ({ x0: Math.max(0, a.x0), x1: Math.min(width, a.x1), cut: a.y0 }));
  if (bands.length === 0) return null;
  for (let changed = true; changed; ) {
    changed = false;
    // Überlappende Streifen vereinen
    bands.sort((a, b) => a.x0 - b.x0);
    const merged: typeof bands = [];
    for (const b of bands) {
      const last = merged[merged.length - 1];
      if (last && b.x0 < last.x1) {
        last.x1 = Math.max(last.x1, b.x1);
        last.cut = Math.min(last.cut, b.cut);
      } else merged.push({ ...b });
    }
    bands = merged;
    // Was den Schnitt eines Streifens kreuzt, endet ebenfalls darüber (und verbreitert ihn ggf.)
    for (const b of bands) {
      for (const a of atoms) {
        if (a.y0 < b.cut && a.y1 > b.cut && overlaps(a, b)) {
          b.cut = a.y0;
          b.x0 = Math.max(0, Math.min(b.x0, a.x0));
          b.x1 = Math.min(width, Math.max(b.x1, a.x1));
          changed = true;
        }
      }
      if (b.cut < min) return null;
    }
  }
  // Ganze Breite in Bereiche teilen: Streifen und Lücken dazwischen (die enden bei `limit`)
  const regions: { x0: number; x1: number; cut: number }[] = [];
  let x = 0;
  for (const b of bands) {
    if (b.x0 > x) regions.push({ x0: x, x1: b.x0, cut: limit });
    regions.push({ x0: Math.max(b.x0, x), x1: b.x1, cut: b.cut });
    x = Math.max(x, b.x1);
  }
  if (x < width) regions.push({ x0: x, x1: width, cut: limit });
  const start = Math.min(...regions.map((r) => r.cut));
  // Bereiche ohne Inhalt zwischen `start` und ihrem Schnitt (Lücke zwischen zwei Karten)
  // enden ebenfalls bei `start` – sonst verlängerten sie die Seite um leere Fläche
  for (const r of regions) {
    if (!atoms.some((a) => overlaps(a, r) && a.y1 > start && a.y0 < r.cut)) r.cut = start;
  }
  const end = Math.max(...regions.map((r) => r.cut));
  const here: Mask[] = [];
  const next: Mask[] = [];
  for (const r of regions) {
    // Hintergrundzeile: Mitte der Lücke um den Schnitt (kein Stück in diesem Bereich)
    let above = -Infinity;
    let below = Infinity;
    for (const a of atoms) {
      if (!overlaps(a, r)) continue;
      if (a.y1 <= r.cut) above = Math.max(above, a.y1);
      else if (a.y0 >= r.cut) below = Math.min(below, a.y0);
    }
    const lo = Math.max(above, r.cut - 8);
    const hi = Math.min(below, r.cut + 8);
    const row = (lo + hi) / 2;
    if (r.cut < end) here.push({ x0: r.x0, x1: r.x1, y0: r.cut, y1: end, row });
    if (r.cut > start) next.push({ x0: r.x0, x1: r.x1, y0: start, y1: r.cut, row });
  }
  return { end, start, here, next };
}

/** Sprungmarken eines Abschnitts und ihre möglichen Ziele, in CSS-Pixeln ab seiner linken oberen Ecke */
interface Marks {
  links: { target: string; x: number; y: number; w: number; h: number }[];
  targets: { id: string; y: number }[];
}

function marksOf(section: HTMLElement, box: DOMRect): Marks {
  const links = [...section.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].flatMap((a) =>
    // Je Zeile eine Fläche, etwas höher als die Schrift – leichter zu treffen
    [...a.getClientRects()].map((r) => ({
      target: decodeURIComponent(a.getAttribute('href')!.slice(1)),
      x: r.left - box.left,
      y: r.top - box.top - 2,
      w: r.width,
      h: r.height + 4,
    })),
  );
  const targets = [section, ...section.querySelectorAll<HTMLElement>('[id]')]
    .filter((el) => el.id)
    .map((el) => ({ id: el.id, y: Math.max(0, el.getBoundingClientRect().top - box.top) }));
  return { links, targets };
}

async function jpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) throw new Error('Bild ließ sich nicht erzeugen');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Baut das PDF aus `root` (bekommt `.is-pdf`); Seiten sind die Elemente zu `sections`
 * (relativ zur Wurzel). Jede Seite wird für sich in einer Hülle mit Klasse und `style` der
 * Wurzel gezeichnet (Branding-Farben). Optional `onProgress(fertig, gesamt)` zählt die Seiten.
 */
export async function pagesPdf(
  root: HTMLElement,
  {
    sections: selector = ':scope > section',
    title,
    pack,
  }: {
    sections?: string;
    title: string;
    /** Kurze Seiten hintereinander auf eine PDF-Seite packen – außer denen zu `alone` (Selektor) */
    pack?: { alone: string };
  },
  onProgress?: (done: number, total: number) => void,
): Promise<Blob> {
  const inline = inliner();
  const css = await pageCss(inline);

  // Unsichtbare Kopie in Druckbreite – in einem eigenen Rahmen, damit Media-Queries wie im
  // SVG-Bild (Breite CSS_W) greifen, auch auf dem Handy. Misst die Höhen jeder Seite.
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position: fixed; left: -100000px; top: 0; width: ${CSS_W}px; height: 800px; border: 0; visibility: hidden;`;
  document.body.append(frame);

  try {
    const doc = frame.contentDocument;
    if (!doc) throw new Error('Rahmen nicht verfügbar');
    // Ohne Doctype mäße der Rahmen im Quirks-Modus: andere Zeilenhöhen als im Bild, das Seitenende fehlte
    doc.open();
    doc.write('<!doctype html><html><head></head><body></body></html>');
    doc.close();
    doc.documentElement.dataset.theme = 'light';
    const loads: Promise<unknown>[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]')) {
      const clone = doc.importNode(el, true) as HTMLElement;
      if (clone instanceof HTMLLinkElement) loads.push(new Promise((resolve) => clone.addEventListener('load', resolve, { once: true })));
      doc.head.append(clone);
    }
    doc.head.append(
      Object.assign(doc.createElement('style'), {
        textContent: '*, *::before, *::after { animation: none !important; transition: none !important; }',
      }),
    );
    const copy = doc.importNode(root, true) as HTMLElement;
    copy.classList.add('is-pdf');
    copy.querySelectorAll('.no-print').forEach((el) => el.remove());
    doc.body.append(copy);
    await Promise.race([Promise.all(loads), new Promise((resolve) => setTimeout(resolve, 3000))]);

    await Promise.all(
      [...copy.querySelectorAll('img')].map(async (img) => {
        const data = await inline(img.currentSrc || img.src);
        img.removeAttribute('srcset');
        img.removeAttribute('loading');
        if (data) img.src = data;
        await img.decode().catch(() => undefined);
      }),
    );
    await doc.fonts.ready;
    await nextFrame();
    await nextFrame();

    const sections = [...copy.querySelectorAll<HTMLElement>(selector)];
    if (sections.length === 0) throw new Error('Keine Seiten gefunden');
    const bodyStyle = getComputedStyle(doc.body);
    const wrapperStyle = [
      copy.getAttribute('style') ?? '',
      `width: ${CSS_W}px`,
      'margin: 0',
      'background: #fff',
      `font-family: ${bodyStyle.fontFamily}`,
      'color: var(--ink)',
      'line-height: 1.5',
      '-webkit-font-smoothing: antialiased',
    ].join('; ');
    const serializer = new XMLSerializer();
    const style = serializer.serializeToString(Object.assign(document.createElement('style'), { textContent: css }));
    const pages: PlacedPage[] = [];
    // Ziele stehen erst fest, wenn alle Seiten verteilt sind – Links deshalb zuletzt auflösen
    const targets = new Map<string, { page: number; top: number }>();
    const links: { page: number; target: string; x: number; y: number; w: number; h: number }[] = [];
    /** CSS-Pixel → Punkt */
    const toPt = CONTENT_W / CSS_W;
    const fullW = CSS_W * SCALE;
    /** Inhaltshöhe einer PDF-Seite in CSS-Pixeln */
    const pageH = Math.floor((CSS_W * SCALE * CONTENT_H) / CONTENT_W) / SCALE;
    /** Auf ganze Bildpunkte runden – Scheiben schließen ohne doppelte oder fehlende Zeile aneinander */
    const px = (y: number) => Math.round(y * SCALE) / SCALE;

    // Eine PDF-Seite: Ausschnitte (Abschnitt bzw. Teil davon) untereinander, dazwischen PACK_GAP
    type Piece = { img: HTMLImageElement; top: number; height: number; masks: Mask[]; marks: Marks };
    let open: { pieces: Piece[]; used: number; packable: boolean } | null = null;
    const flush = async () => {
      if (!open) return;
      const page = open;
      open = null;
      const canvas = document.createElement('canvas');
      canvas.width = fullW;
      canvas.height = Math.max(1, Math.round(page.used * SCALE));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas nicht verfügbar');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      let y = 0;
      for (const [k, piece] of page.pieces.entries()) {
        if (k > 0) {
          ctx.fillStyle = '#d9d9d9';
          ctx.fillRect(0, Math.round((y + PACK_GAP / 2) * SCALE), fullW, SCALE);
          y += PACK_GAP;
        }
        ctx.drawImage(piece.img, 0, piece.top, CSS_W, piece.height, 0, Math.round(y * SCALE), fullW, Math.round(piece.height * SCALE));
        for (const m of piece.masks) {
          const y0 = Math.max(m.y0, piece.top);
          const y1 = Math.min(m.y1, piece.top + piece.height);
          if (y1 <= y0) continue;
          const dy = Math.round((y + y0 - piece.top) * SCALE);
          ctx.drawImage(piece.img, m.x0, m.row, m.x1 - m.x0, 1 / SCALE, m.x0 * SCALE, dy, (m.x1 - m.x0) * SCALE, Math.round((y + y1 - piece.top) * SCALE) - dy);
        }
        const inside = (at: number) => at >= piece.top && at < piece.top + piece.height;
        const topOf = (at: number) => PAGE_H - MARGIN - (y + at - piece.top) * toPt;
        for (const t of piece.marks.targets) {
          if (inside(t.y) && !targets.has(t.id)) targets.set(t.id, { page: pages.length, top: Math.min(PAGE_H, topOf(t.y) + 8) });
        }
        for (const l of piece.marks.links) {
          const mid = l.y + l.h / 2;
          // Übermaltes steht auf der Nachbarseite (Treppenschnitt)
          if (!inside(mid) || piece.masks.some((m) => mid >= m.y0 && mid < m.y1 && l.x < m.x1 && l.x + l.w > m.x0)) continue;
          links.push({ page: pages.length, target: l.target, x: MARGIN + l.x * toPt, y: topOf(l.y + l.h), w: l.w * toPt, h: l.h * toPt });
        }
        y += piece.height;
      }
      const h = (canvas.height / fullW) * CONTENT_W;
      pages.push({
        image: { data: await jpeg(canvas), width: fullW, height: canvas.height, format: 'jpeg' },
        width: PAGE_W,
        height: PAGE_H,
        x: MARGIN,
        y: PAGE_H - MARGIN - h,
        w: CONTENT_W,
        h,
      });
      await nextFrame(); // Seite bleibt bedienbar, Fortschritt sichtbar
    };

    for (const [i, section] of sections.entries()) {
      onProgress?.(i, sections.length);
      // Gemessen wird genau das, was gezeichnet wird: die Hülle mit nur dieser Seite darin
      const wrapper = doc.createElement('div');
      wrapper.className = copy.className;
      wrapper.setAttribute('style', wrapperStyle);
      const clone = section.cloneNode(true) as HTMLElement;
      wrapper.append(clone);
      doc.body.append(wrapper);
      const box = wrapper.getBoundingClientRect();
      const height = px(Math.max(box.height, clone.getBoundingClientRect().bottom - box.top));
      const marks = marksOf(clone, box);
      const atoms = height > pageH ? atomsOf(clone, box, pageH) : [];
      wrapper.remove();
      const html = serializer.serializeToString(wrapper);
      // data-theme="light": Das PDF ist ein Dokument auf Papier – auch im Dunkelmodus hell
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" data-theme="light" width="${CSS_W}" height="${Math.ceil(height)}">` +
        `<foreignObject x="0" y="0" width="100%" height="100%">` +
        `<div xmlns="http://www.w3.org/1999/xhtml">${style}${html}</div>` +
        `</foreignObject></svg>`;
      const img = await svgImage(svg);

      // Teile in Seitenhöhe: Schnitt an der tiefsten Kante, die nichts zerschneidet
      const pieces: Piece[] = [];
      let measured: { atoms: Atom[]; strict: Span[]; firm: Span[] } | null = null;
      let top = 0;
      let carry: Mask[] = []; // schon auf der vorigen Seite Gezeigtes (Treppenschnitt)
      while (height - top > pageH) {
        if (!measured) {
          const spans = (list: Atom[]) => merge(list.map((a): Span => [a.y0, a.y1]));
          measured = { atoms, strict: spans(atoms), firm: spans(atoms.filter((a) => a.firm)) };
        }
        const limit = top + pageH;
        // 1. gerade Kante, die nichts zerschneidet; 2. Treppe für Spalten nebeneinander;
        // 3. gerade Kante zwischen Textzeilen/Bildern; 4. ruhige Bildzeile; 5. harter Schnitt
        const straight = safeCut(measured.strict, limit, top + pageH * 0.8);
        const stairMin = top + pageH * 0.4;
        // Zweiter Versuch ohne große Flächen: Eine fast seitenhohe Spalte darf zwischen ihren Karten enden
        const stair =
          straight === null
            ? (stairCut(measured.atoms, CSS_W, limit, stairMin) ??
              stairCut(measured.atoms.filter((a) => a.y1 - a.y0 < pageH * 0.4), CSS_W, limit, stairMin))
            : null;
        if (stair) {
          const start = px(stair.start);
          pieces.push({ img, top, height: px(stair.end) - top, masks: [...carry, ...stair.here], marks });
          carry = stair.next;
          top = start;
          continue;
        }
        let cut = straight ?? safeCut(measured.firm, limit, top + pageH * 0.25);
        if (cut === null) {
          const canvas = document.createElement('canvas');
          canvas.width = fullW;
          canvas.height = Math.floor(pageH * SCALE);
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('Canvas nicht verfügbar');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, fullW, canvas.height);
          ctx.drawImage(img, 0, top, CSS_W, pageH, 0, 0, fullW, canvas.height);
          cut = top + quietRow(ctx, fullW, canvas.height) / SCALE;
        }
        cut = Math.min(px(cut), limit);
        pieces.push({ img, top, height: cut - top, masks: carry, marks });
        carry = [];
        top = cut;
      }
      pieces.push({ img, top, height: height - top, masks: carry, marks });

      // Kurze Abschnitte hintereinander auf eine Seite, solange sie ganz passen
      const packable = !!pack && !section.matches(pack.alone);
      if (packable && pieces.length === 1 && open?.pieces.length && open.used + PACK_GAP + height <= pageH && open.packable) {
        open.pieces.push(pieces[0]!);
        open.used += PACK_GAP + height;
        continue;
      }
      await flush();
      for (const [k, piece] of pieces.entries()) {
        open = { pieces: [piece], used: piece.height, packable };
        if (k < pieces.length - 1 || !packable) await flush();
      }
    }
    await flush();
    for (const { page, target, ...area } of links) {
      const to = targets.get(target);
      if (to) (pages[page]!.links ??= []).push({ ...area, ...to });
    }
    onProgress?.(sections.length, sections.length);
    return placedImagesToPdf(pages, title);
  } finally {
    frame.remove();
  }
}

/** Datei speichern (iOS öffnet sie in der Vorschau, von dort teilen/sichern) */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
