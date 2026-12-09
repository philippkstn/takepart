/**
 * Prüfsumme je Folie aus der PPTX – in der Reihenfolge der Präsentation, ausgeblendete inklusive
 * (gleiche Indizes wie `presentation.slides` der PowerPoint-API). Eingerechnet: Folien-XML, ihre
 * Beziehungen und alles, worauf die Folie direkt verweist (Layout, Notizen, Bilder, Diagramme).
 * Damit erkennt das Add-in, welche Folien sich geändert haben – PowerPoint meldet das nicht.
 * Änderungen nur am Folienmaster bemerkt es nicht (dafür bleibt der Knopf).
 */
export async function slideHashes(pptx: Blob): Promise<string[]> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await pptx.arrayBuffer());
  const text = async (path: string) => (await zip.file(path)?.async('string')) ?? '';
  const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
  const resolve = (from: string, target: string) => {
    const parts = from.split('/').slice(0, -1);
    for (const seg of target.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  };
  const relsOf = (path: string) => path.replace(/([^/]+)$/, '_rels/$1.rels');
  const targets = (relsXml: string) =>
    Array.from(parse(relsXml).getElementsByTagNameNS('*', 'Relationship'))
      .filter((r) => r.getAttribute('TargetMode') !== 'External')
      .map((r) => ({ id: r.getAttribute('Id') ?? '', target: r.getAttribute('Target') ?? '' }));

  const presentation = parse(await text('ppt/presentation.xml'));
  const presRels = new Map(targets(await text(relsOf('ppt/presentation.xml'))).map((r) => [r.id, r.target]));
  const hashes: string[] = [];
  for (const sldId of Array.from(presentation.getElementsByTagNameNS('*', 'sldId'))) {
    const rid =
      sldId.getAttribute('r:id') ?? sldId.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? '';
    const target = presRels.get(rid);
    if (!target) continue;
    const slidePath = resolve('ppt/presentation.xml', target);
    const slideRels = await text(relsOf(slidePath));
    const parts: BlobPart[] = [await text(slidePath), '\u0000', slideRels];
    for (const rel of targets(slideRels)) {
      const file = zip.file(resolve(slidePath, rel.target));
      if (file) parts.push('\u0000', rel.target, '\u0000', await file.async('arraybuffer'));
    }
    const digest = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
    hashes.push(Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''));
  }
  return hashes;
}
