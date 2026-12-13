/**
 * Prüfsumme einer Folie aus der PPTX – für den Abgleich mit Google Slides und PowerPoint.
 *
 * Das im Browser gerenderte Folienbild taugt dafür nicht: pdf.js und der WebP-Encoder liefern je
 * Rechner, Browser und teils sogar je Durchlauf andere Bytes, so dass fast jede Seite als geändert
 * galt. Das Google-PDF selbst ist bei unverändertem Deck bytegleich, die PPTX nicht – Google
 * nummeriert bei jedem Export Formen, Bilddateien und Tabellenvorlagen neu. Diese reinen
 * Funktionen machen das Folien-XML davon unabhängig; Teile und Bilder verknüpft die
 * Web-App (`lib/pptxHash.ts`) über ihren Inhalt statt über ihren Dateinamen.
 */

/** GUID der Tabellenvorlage → ihr Inhalt (Google vergibt bei jedem Export neue GUIDs) */
export function tableStyleKeys(tableStylesXml: string): Map<string, string> {
  const keys = new Map<string, string>();
  for (const m of tableStylesXml.matchAll(/<a:tblStyle\b[^>]*\bstyleId="(\{[^}]+\})"[^>]*>([\s\S]*?)<\/a:tblStyle>/g)) {
    keys.set(m[1]!, m[2]!);
  }
  return keys;
}

/**
 * Folien-, Layout- oder Master-XML ohne exportabhängige Nummern: Form-Kennungen in der
 * Reihenfolge ihres Auftretens neu nummeriert (samt Verweisen aus Verbindern und Animationen),
 * laufende Zähler in Formnamen entfernt, Tabellenvorlagen über ihren Inhalt.
 */
export function normalizeSlideXml(xml: string, tableStyles: Map<string, string>): string {
  const ids = new Map<string, string>();
  for (const m of xml.matchAll(/<p:cNvPr\b[^>]*?\sid="(\d+)"/g)) {
    if (!ids.has(m[1]!)) ids.set(m[1]!, String(ids.size + 1));
  }
  const mapped = (id: string) => ids.get(id) ?? `?${id}`;
  return xml
    .replace(/(<p:cNvPr\b[^>]*?\sid=")(\d+)"/g, (_, head: string, id: string) => `${head}${mapped(id)}"`)
    .replace(/(<a:(?:stCxn|endCxn)\b[^>]*?\sid=")(\d+)"/g, (_, head: string, id: string) => `${head}${mapped(id)}"`)
    .replace(/(\sspid=")(\d+)"/g, (_, head: string, id: string) => `${head}${mapped(id)}"`)
    .replace(/name="Google Shape;\d+;[A-Za-z0-9_:]*"/g, 'name="Google Shape"')
    .replace(/name="Shape \d+"/g, 'name="Shape"')
    .replace(/<a:tableStyleId>(\{[^}]+\})<\/a:tableStyleId>/g, (all, guid: string) => {
      const style = tableStyles.get(guid);
      return style === undefined ? all : `<a:tableStyleId>${style}</a:tableStyleId>`;
    });
}

/** Formen mit Foliennummer-Feld, jeweils ob sie ein Platzhalter sind */
function slideNumberShapes(xml: string): boolean[] {
  return Array.from(xml.matchAll(/<p:sp(?:\s[^>]*)?>[\s\S]*?<\/p:sp>/g))
    .filter((m) => /<a:fld\b[^>]*type="slidenum"/.test(m[0]))
    .map((m) => /<p:ph\b/.test(m[0]));
}

/**
 * Zeigt die Folie ihre Nummer? Das Feld steht im XML nur als `‹#›` – die Zahl ändert sich mit
 * jeder Folie davor, ohne dass sich das XML ändert; dann gehört die Stelle in die Prüfsumme.
 * Auf der Folie zählt jedes Feld, in Layout/Master nur Felder außerhalb von Platzhaltern
 * (Platzhalter erscheinen nur, wenn die Folie sie übernimmt – dann stehen sie in ihrem XML).
 */
export function showsSlideNumber(slideXml: string, inherited: string[]): boolean {
  if (/<a:fld\b[^>]*type="slidenum"/.test(slideXml)) return true;
  return inherited.some((xml) => slideNumberShapes(xml).some((isPlaceholder) => !isPlaceholder));
}
