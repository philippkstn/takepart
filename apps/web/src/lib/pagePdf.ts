import { placedImagesToPdf, type PlacedPage } from './imagePdf.ts';

/*
 * Seiten direkt als PDF-Datei – ohne Druckdialog und ohne PDF-Software auf dem Server
 * (Fotoprotokoll, Folien-Freigabe). Jede Seite (`section`, wie beim Drucken je eine Seite) wird
 * im Browser gerendert: Kopie samt aller Stylesheets, Schriften und Bilder als SVG
 * (`foreignObject`) → Canvas → JPEG, daraus ein PDF in A4 quer. Lange Seiten werden an einer
 * ruhigen Zeile (gleichfarbige Bildzeile, z. B. zwischen zwei Karten) umbrochen.
 * Der Text ist im PDF nicht markierbar – dafür bleibt „Drucken“ als zweiter Weg.
 * Druckregeln der Seite spiegelt sie als `.is-pdf` an der Wurzel (`@media print` greift hier nicht).
 */

/** A4 quer in Punkt, Rand 12 mm wie beim Drucken */
const PAGE_W = 841.89;
const PAGE_H = 595.28;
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

/** Erste ruhige Zeile von unten (alle Stichproben gleichfarbig) – dort wird umbrochen */
function quietRow(ctx: CanvasRenderingContext2D, width: number, height: number): number {
  const lowest = Math.floor(height * (1 - MAX_BREAK_SEARCH));
  const { data } = ctx.getImageData(0, lowest, width, height - lowest);
  for (let y = height - lowest - 1; y > 0; y--) {
    const row = y * width * 4;
    const r = data[row]!;
    const g = data[row + 1]!;
    const b = data[row + 2]!;
    let quiet = true;
    for (let x = 0; x < width; x += 3) {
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

async function jpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) throw new Error('Bild ließ sich nicht erzeugen');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Baut das PDF aus `root` (bekommt `.is-pdf`); Seiten sind die Elemente zu `sections`
 * (relativ zur Wurzel). Jede Seite wird für sich in einer Hülle mit Klasse und `style` der
 * Wurzel gezeichnet (Branding-Farben). `onProgress(fertig, gesamt)` zählt die Seiten.
 */
export async function pagesPdf(
  root: HTMLElement,
  { sections: selector = ':scope > section', title }: { sections?: string; title: string },
  onProgress: (done: number, total: number) => void,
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
    const pages: PlacedPage[] = [];
    const sliceH = Math.floor((CSS_W * SCALE * CONTENT_H) / CONTENT_W);

    for (const [i, section] of sections.entries()) {
      onProgress(i, sections.length);
      const height = Math.ceil(section.getBoundingClientRect().height);
      const wrapper = doc.createElement('div');
      wrapper.className = copy.className;
      wrapper.setAttribute('style', wrapperStyle);
      wrapper.append(section.cloneNode(true));
      const html = serializer.serializeToString(wrapper);
      const style = serializer.serializeToString(Object.assign(document.createElement('style'), { textContent: css }));
      // data-theme="light": Das PDF ist ein Dokument auf Papier – auch im Dunkelmodus hell
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" data-theme="light" width="${CSS_W}" height="${height}">` +
        `<foreignObject x="0" y="0" width="100%" height="100%">` +
        `<div xmlns="http://www.w3.org/1999/xhtml">${style}${html}</div>` +
        `</foreignObject></svg>`;
      const img = await svgImage(svg);

      const fullW = CSS_W * SCALE;
      const fullH = height * SCALE;
      let top = 0;
      while (top < fullH - 2) {
        const want = Math.min(sliceH, fullH - top);
        const canvas = document.createElement('canvas');
        canvas.width = fullW;
        canvas.height = want;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Canvas nicht verfügbar');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, fullW, want);
        ctx.drawImage(img, 0, top / SCALE, CSS_W, want / SCALE, 0, 0, fullW, want);
        // Nicht die letzte Scheibe: an einer ruhigen Zeile umbrechen
        const cut = top + want < fullH ? quietRow(ctx, fullW, want) : want;
        let out = canvas;
        if (cut < want) {
          out = document.createElement('canvas');
          out.width = fullW;
          out.height = cut;
          out.getContext('2d')!.drawImage(canvas, 0, 0);
        }
        const h = (cut / fullW) * CONTENT_W;
        pages.push({
          image: { data: await jpeg(out), width: fullW, height: cut, format: 'jpeg' },
          width: PAGE_W,
          height: PAGE_H,
          x: MARGIN,
          y: PAGE_H - MARGIN - h,
          w: CONTENT_W,
          h,
        });
        top += cut;
        await nextFrame(); // Seite bleibt bedienbar, Fortschritt sichtbar
      }
    }
    onProgress(sections.length, sections.length);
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
