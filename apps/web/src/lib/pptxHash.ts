import { normalizeSlideXml, showsSlideNumber, tableStyleKeys } from '@slides/shared';
import type JSZip from 'jszip';

/**
 * Prüfsumme je Folie aus der PPTX (Abgleich mit Google Slides und PowerPoint, siehe shared
 * `pptxHash.ts`): Folien-XML ohne exportabhängige Nummern, dazu alles, worauf es verweist
 * (Layout → Master → Design, Bilder, Diagramme) – verknüpft über Beziehungs-Kennung, Art und
 * Inhalt, nie über Dateinamen (Google nummeriert Bilddateien bei jedem Export neu). Notizen
 * zählen hier nicht (die rechnet der Abgleich als Text hinzu), die Foliennummer nur, wenn die
 * Folie sie zeigt. Folienformat und erste Foliennummer gehören zu jeder Folie.
 */
export async function slideContentHashes(zip: JSZip, presentationXml: string, slidePaths: string[]): Promise<string[]> {
  const tableStyles = tableStyleKeys((await zip.file('ppt/tableStyles.xml')?.async('string')) ?? '');
  const size = /<p:sldSz\b[^>]*>/.exec(presentationXml)?.[0] ?? '';
  const firstNumber = Number(/<p:presentation\b[^>]*\bfirstSlideNum="(\d+)"/.exec(presentationXml)?.[1] ?? 1);

  const resolve = (from: string, target: string) => {
    const parts = from.split('/').slice(0, -1);
    for (const seg of target.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  };
  const texts = new Map<string, Promise<string>>();
  const text = (path: string) => {
    if (!texts.has(path)) texts.set(path, zip.file(path)?.async('string') ?? Promise.resolve(''));
    return texts.get(path)!;
  };
  const relsOf = async (path: string) => {
    const xml = await text(path.replace(/([^/]+)$/, '_rels/$1.rels'));
    return Array.from(xml.matchAll(/<Relationship\b[^>]*>/g), ([tag]) => {
      const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
      return {
        id: attr('Id'),
        type: attr('Type').replace(/^.*\//, ''),
        target: attr('Target'),
        external: attr('TargetMode') === 'External',
      };
    }).sort((a, b) => a.id.localeCompare(b.id));
  };
  const digest = async (parts: BlobPart[]) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer())), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');

  // Notizen rechnet der Abgleich als Text, Rückverweise auf Folien und die Layouts eines Masters
  // (nur das eigene zählt) gehören nicht zum Aussehen dieser Folie
  const skip = (from: string, type: string) =>
    type === 'notesSlide' || type === 'slide' || (type === 'slideLayout' && from.includes('slideMasters/'));
  const hashes = new Map<string, Promise<string>>();
  const partHash = (path: string, depth: number): Promise<string> => {
    const key = `${depth}:${path}`;
    if (!hashes.has(key)) {
      hashes.set(
        key,
        (async () => {
          const file = zip.file(path);
          if (!file) return '';
          const parts: BlobPart[] = [
            path.endsWith('.xml') ? normalizeSlideXml(await text(path), tableStyles) : await file.async('arraybuffer'),
          ];
          if (depth > 0) {
            for (const rel of await relsOf(path)) {
              if (skip(path, rel.type)) continue;
              const target = rel.external ? rel.target : await partHash(resolve(path, rel.target), depth - 1);
              parts.push(`\u0000${rel.id}|${rel.type}|${target}`);
            }
          }
          return digest(parts);
        })(),
      );
    }
    return hashes.get(key)!;
  };

  /** Layout und Master der Folie (für Foliennummern außerhalb von Platzhaltern) */
  const inherited = async (slidePath: string) => {
    const layout = (await relsOf(slidePath)).find((r) => r.type === 'slideLayout');
    if (!layout) return [];
    const layoutPath = resolve(slidePath, layout.target);
    const master = (await relsOf(layoutPath)).find((r) => r.type === 'slideMaster');
    return Promise.all([text(layoutPath), ...(master ? [text(resolve(layoutPath, master.target))] : [])]);
  };

  return Promise.all(
    slidePaths.map(async (path, i) => {
      // Folie → Layout → Master → Design
      const content = await partHash(path, 3);
      const number = showsSlideNumber(await text(path), await inherited(path)) ? `#${firstNumber + i}` : '';
      return digest(['pptx-v1', size, content, number]);
    }),
  );
}
