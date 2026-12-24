/**
 * Schlichtes PDF aus Bildern (je Seite ein Bild; Fotoprotokoll als Download, und seitenfüllend: JPEG oder verlustfrei als
 * zlib-komprimierte RGB-Pixel) – Ersatz, wenn PowerPoint
 * die Präsentation nicht als PDF herausgibt (PowerPoint für Mac und im Web). Der Abgleich rendert es wie
 * jedes andere PDF; Text gibt es darin nicht (Titel kommen dann aus der PPTX).
 */
export interface ImagePage {
  data: Uint8Array;
  width: number;
  height: number;
  /** `jpeg`: JPEG-Datei; `flate`: RGB-Pixel (8 Bit je Kanal), zlib-komprimiert */
  format: 'jpeg' | 'flate';
}

/** Eine PDF-Seite (Maße in Punkt) mit einem Bild an fester Stelle (x/y von unten links) */
export interface PlacedPage {
  image: ImagePage;
  width: number;
  height: number;
  x: number;
  y: number;
  w: number;
  h: number;
  links?: PageLink[];
}

/** Anklickbare Fläche (Punkt, x/y von unten links), springt zur Stelle `top` auf Seite `page` (ab 0) */
export interface PageLink {
  x: number;
  y: number;
  w: number;
  h: number;
  page: number;
  top: number;
}

/** Je Folienbild eine Seite in Bildgröße: 4 Bildpunkte je PDF-Punkt (3840 px → 960 pt, wie ein normaler Folienexport) */
export function imagesToPdf(pages: ImagePage[]): Blob {
  return placedImagesToPdf(
    pages.map((image) => {
      const w = +(image.width / 4).toFixed(2);
      const h = +(image.height / 4).toFixed(2);
      return { image, width: w, height: h, x: 0, y: 0, w, h };
    }),
  );
}

const pt = (n: number) => +n.toFixed(2);

export function placedImagesToPdf(pages: PlacedPage[], title?: string): Blob {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (chunk: Uint8Array | string) => {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: (string | Uint8Array)[]) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  // 1 Katalog, 2 Seitenbaum, je Seite drei Objekte: Seite, Inhalt, Bild; zuletzt Info
  const pageId = (i: number) => 3 + i * 3;
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`]);
  pages.forEach((page, i) => {
    const { image } = page;
    const id = pageId(i);
    const content = `q ${pt(page.w)} 0 0 ${pt(page.h)} ${pt(page.x)} ${pt(page.y)} cm /Im0 Do Q`;
    // Sprungmarken stehen direkt in der Seite – so bleibt es bei drei Objekten je Seite
    const annots = (page.links ?? [])
      .map(
        (l) =>
          `<< /Type /Annot /Subtype /Link /Rect [${pt(l.x)} ${pt(l.y)} ${pt(l.x + l.w)} ${pt(l.y + l.h)}] /Border [0 0 0] /Dest [${pageId(l.page)} 0 R /XYZ 0 ${pt(l.top)} null] >>`,
      )
      .join(' ');
    object(id, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(page.width)} ${pt(page.height)}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R${annots ? ` /Annots [${annots}]` : ''} >>`,
    ]);
    object(id + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${image.format === 'jpeg' ? 'DCTDecode' : 'FlateDecode'} /Length ${image.data.length} >>\nstream\n`,
      image.data,
      '\nendstream',
    ]);
  });
  const infoId = 3 + pages.length * 3;
  // Titel als UTF-16BE in Hex – Umlaute ohne eigene Kodierung
  const hex = title
    ? 'FEFF' +
      title
        .split('')
        .map((c) => c.charCodeAt(0).toString(16).padStart(4, '0'))
        .join('')
        .toUpperCase()
    : null;
  object(infoId, [`<< /Producer (TakePart)${hex ? ` /Title <${hex}>` : ''} >>`]);

  const count = infoId + 1;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}
