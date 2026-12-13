import { describe, expect, it } from 'vitest';
import { normalizeSlideXml, showsSlideNumber, tableStyleKeys } from './index.ts';

/**
 * Prüfsumme einer Folie aus der PPTX (statt aus dem im Browser gerenderten Bild, das je Rechner
 * und sogar je Durchlauf anders ausfällt). Google exportiert dieselbe Folie bei jedem Export
 * etwas anders. Was schiefgehen kann:
 *  - die laufenden Form-Nummern (`p:cNvPr id`, „Google Shape;<n>;“, „Shape <n>“) verschieben sich,
 *    sobald sich irgendwo im Deck etwas ändert – jede Folie gälte als geändert
 *  - Verweise auf Formen (Verbinder, Animationen) zeigen nach dem Umnummerieren ins Leere oder
 *    auf eine andere Form – eine echte Änderung der Animation fiele nicht auf
 *  - die Tabellenvorlage hat bei jedem Export eine neue GUID
 *  - eine echte Änderung (Text, Lage, andere Tabellenvorlage) gilt als unverändert –
 *    dann bliebe das alte Bild stehen, auch bei „Jetzt abgleichen“
 *  - die Foliennummer (`‹#›`-Feld) ändert sich mit jeder eingefügten Folie davor, das XML nicht
 *  - neuere Google-Folien tragen in den Formnamen ihre Position („Google Shape;54;p13“) – eine Folie
 *    davor einfügen hieße, alle folgenden neu einzulesen
 */
const slide = (shapes: string, timing = '') =>
  `<p:sld><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name="Shape 1"/></p:nvGrpSpPr>${shapes}</p:spTree></p:cSld>${timing}</p:sld>`;
const shape = (id: number, text: string, n = id) =>
  `<p:sp><p:nvSpPr><p:cNvPr descr="Bild" id="${id}" name="Google Shape;${n};p42"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
const anim = (id: number) => `<p:timing><p:spTgt spid="${id}"/></p:timing>`;
const connector = (id: number, from: number, to: number) =>
  `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvCxnSpPr><a:stCxn id="${from}" idx="1"/><a:endCxn id="${to}" idx="3"/></p:cNvCxnSpPr></p:nvCxnSpPr></p:cxnSp>`;

describe('Folien-XML für die Prüfsumme', () => {
  const none = new Map<string, string>();

  it('verschobene Form-Nummern aus einem späteren Export ergeben dasselbe', () => {
    const a = slide(shape(687, 'Hallo') + shape(688, 'Welt') + connector(689, 687, 688), anim(688));
    const b = slide(shape(699, 'Hallo', 12) + shape(700, 'Welt', 13) + connector(701, 699, 700), anim(700));
    expect(normalizeSlideXml(a, none)).toBe(normalizeSlideXml(b, none));
  });

  it('eine Folie, die eine Stelle weiterrückt (p13 → p14), bleibt dieselbe', () => {
    const at = (page: string) =>
      slide(
        `<p:sp><p:nvSpPr><p:cNvPr id="54" name="Google Shape;54;${page}"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>Agenda</a:t></a:r></a:p></p:txBody></p:sp>`,
      );
    expect(normalizeSlideXml(at('p13'), none)).toBe(normalizeSlideXml(at('p14'), none));
  });

  it('eine Animation auf einer anderen Form bleibt eine Änderung', () => {
    const a = slide(shape(5, 'Hallo') + shape(6, 'Welt'), anim(5));
    const b = slide(shape(5, 'Hallo') + shape(6, 'Welt'), anim(6));
    expect(normalizeSlideXml(a, none)).not.toBe(normalizeSlideXml(b, none));
  });

  it('ein Verbinder an einer anderen Form bleibt eine Änderung', () => {
    const a = slide(shape(5, 'A') + shape(6, 'B') + shape(7, 'C') + connector(8, 5, 6));
    const b = slide(shape(5, 'A') + shape(6, 'B') + shape(7, 'C') + connector(8, 5, 7));
    expect(normalizeSlideXml(a, none)).not.toBe(normalizeSlideXml(b, none));
  });

  it('geänderter Text bleibt eine Änderung', () => {
    expect(normalizeSlideXml(slide(shape(5, 'Hallo')), none)).not.toBe(normalizeSlideXml(slide(shape(5, 'Hallo!')), none));
  });

  it('Tabellenvorlage: neue GUID bei gleichem Inhalt ergibt dasselbe, anderer Inhalt nicht', () => {
    const styles = (guid: string, fill: string) =>
      `<a:tblStyleLst def="${guid}"><a:tblStyle styleId="${guid}" styleName="Table_0"><a:wholeTbl><a:fill>${fill}</a:fill></a:wholeTbl></a:tblStyle></a:tblStyleLst>`;
    const table = (guid: string) => slide(`<a:tbl><a:tblPr><a:tableStyleId>${guid}</a:tableStyleId></a:tblPr></a:tbl>`);
    const g1 = '{C88D0CBC-3172-4526-BFE9-EB63210FD1D8}';
    const g2 = '{BF339EE0-F58D-4E8D-BB57-C0D038FB5A1D}';
    const a = normalizeSlideXml(table(g1), tableStyleKeys(styles(g1, 'rot')));
    expect(normalizeSlideXml(table(g2), tableStyleKeys(styles(g2, 'rot')))).toBe(a);
    expect(normalizeSlideXml(table(g2), tableStyleKeys(styles(g2, 'blau')))).not.toBe(a);
  });
});

describe('Foliennummer auf der Folie', () => {
  const field = '<a:fld id="{0}" type="slidenum"><a:t>‹#›</a:t></a:fld>';
  const placeholder = `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum" idx="12"/></p:nvPr></p:nvSpPr><p:txBody><a:p>${field}</a:p></p:txBody></p:sp>`;
  const free = `<p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p>${field}</a:p></p:txBody></p:sp>`;

  it('Feld auf der Folie selbst zählt', () => {
    expect(showsSlideNumber(slide(placeholder), [])).toBe(true);
  });

  it('Platzhalter im Layout/Master zählen nicht – sie erscheinen nur, wenn die Folie sie übernimmt', () => {
    expect(showsSlideNumber(slide(shape(5, 'x')), [slide(placeholder)])).toBe(false);
  });

  it('freies Feld im Layout/Master erscheint auf jeder Folie', () => {
    expect(showsSlideNumber(slide(shape(5, 'x')), [slide(free)])).toBe(true);
  });
});
