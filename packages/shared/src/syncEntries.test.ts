import { describe, expect, it } from 'vitest';
import { planNotes, type PptxSlideInfo } from './deck.ts';
import { syncEntries } from './syncEntries.ts';

const s = (key: string, hidden = false): PptxSlideInfo => ({ notes: '', hidden, pptKey: key, title: key });

describe('syncEntries – Seitenliste für den Abgleich mit ausgeblendeten Folien', () => {
  it('Google-PDF enthält ausgeblendete Seiten: jede Seite mit Bild, ausgeblendete markiert', () => {
    const info = [s('a'), s('b', true), s('c')];
    const entries = syncEntries(planNotes(info, 3, true), info, true);
    expect(entries.map((e) => [e.pdfPage, e.hidden])).toEqual([
      [0, false],
      [1, true],
      [2, false],
    ]);
  });

  it('PowerPoint-PDF ohne ausgeblendete: ausgeblendete Folie ohne Bild an ihrer Stelle, dahinter stimmen die Seiten', () => {
    const info = [s('a'), s('b', true), s('c'), s('d')];
    const entries = syncEntries(planNotes(info, 3, true), info, true);
    expect(entries.map((e) => [e.slide?.pptKey, e.pdfPage, e.hidden])).toEqual([
      ['a', 0, false],
      ['b', null, true],
      ['c', 1, false],
      ['d', 2, false],
    ]);
  });

  it('ausgeblendete am Anfang und am Ende', () => {
    const info = [s('a', true), s('b'), s('c', true)];
    const entries = syncEntries(planNotes(info, 1, true), info, true);
    expect(entries.map((e) => [e.slide?.pptKey, e.pdfPage])).toEqual([
      ['a', null],
      ['b', 0],
      ['c', null],
    ]);
  });

  it('ohne bildlose Einträge (erste Verknüpfung): nur die Seiten des PDFs', () => {
    const info = [s('a'), s('b', true), s('c')];
    const entries = syncEntries(planNotes(info, 2, true), info, false);
    expect(entries.map((e) => [e.slide?.pptKey, e.pdfPage, e.hidden])).toEqual([
      ['a', 0, false],
      ['c', 1, false],
    ]);
  });

  it('ohne PPTX: Sichtbarkeit unbekannt (null) – nichts wird ein- oder ausgeblendet', () => {
    const entries = syncEntries(planNotes(null, 2, true), null, true);
    expect(entries.map((e) => [e.pdfPage, e.hidden])).toEqual([
      [0, null],
      [1, null],
    ]);
  });

  it('PDF passt nicht zur PPTX: Sichtbarkeit unbekannt, keine Folie zugeordnet', () => {
    const info = [s('a'), s('b', true), s('c')];
    const entries = syncEntries(planNotes(info, 5, true), info, true);
    expect(entries).toHaveLength(5);
    expect(entries.every((e) => e.hidden === null && e.slide === null)).toBe(true);
  });

  it('keine ausgeblendeten Folien: alle sichtbar, jede mit Seite', () => {
    const info = [s('a'), s('b')];
    const entries = syncEntries(planNotes(info, 2, true), info, true);
    expect(entries.map((e) => [e.pdfPage, e.hidden])).toEqual([
      [0, false],
      [1, false],
    ]);
  });
});
