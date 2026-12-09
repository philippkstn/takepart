/**
 * Schlichtes PDF aus Folienbildern (je Seite ein Bild, seitenfüllend: JPEG oder verlustfrei als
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

export function imagesToPdf(pages: ImagePage[]): Blob {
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
  // 1 Katalog, 2 Seitenbaum, je Seite drei Objekte: Seite, Inhalt, Bild
  const pageId = (i: number) => 3 + i * 3;
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`]);
  pages.forEach((page, i) => {
    // 4 Bildpunkte je PDF-Punkt: 3840 px → 960 pt, wie ein normaler Folienexport
    const w = +(page.width / 4).toFixed(2);
    const h = +(page.height / 4).toFixed(2);
    const id = pageId(i);
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(id, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
    ]);
    object(id + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${page.format === 'jpeg' ? 'DCTDecode' : 'FlateDecode'} /Length ${page.data.length} >>\nstream\n`,
      page.data,
      '\nendstream',
    ]);
  });

  const count = 3 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}
