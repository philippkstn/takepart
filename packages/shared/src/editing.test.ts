import { describe, expect, it } from 'vitest';
import { mergeConfig, rebaseDraft, sameValue } from './index.ts';

/**
 * Zwei Personen bearbeiten dieselbe Folie. Ausgangspunkt `base` ist der Stand,
 * den die speichernde Person zuletzt vom Server hatte, `mine` ihr Entwurf,
 * `theirs` der Stand, den inzwischen jemand anderes gespeichert hat.
 *
 * Was schiefgehen kann:
 *  - eine Änderung der anderen Person geht still verloren (verschiedene Felder)
 *  - zwei verschiedene Änderungen am selben Feld werden still überschrieben
 *  - gleiche Änderungen gelten fälschlich als Konflikt
 *  - Löschen eines Feldes geht verloren oder wird zum Konflikt, obwohl die andere Seite es nicht anfasste
 *  - verschachtelte Werte (Antwortoptionen) werden nach Referenz statt nach Inhalt verglichen,
 *    oder die Reihenfolge der Schlüssel in Objekten zählt als Änderung
 *  - wer nichts geändert hat, bekommt nicht genau den fremden Stand
 */
describe('mergeConfig', () => {
  const base = { question: 'Wie geht’s?', options: ['gut', 'schlecht'], multi: false };

  it('übernimmt Änderungen beider Seiten an verschiedenen Feldern', () => {
    const r = mergeConfig(base, { ...base, question: 'Wie geht es dir?' }, { ...base, multi: true });
    expect(r).toEqual({ merged: { question: 'Wie geht es dir?', options: ['gut', 'schlecht'], multi: true }, conflicts: [] });
  });

  it('meldet verschiedene Änderungen am selben Feld als Konflikt', () => {
    const r = mergeConfig(base, { ...base, question: 'A' }, { ...base, question: 'B' });
    expect(r.conflicts).toEqual(['question']);
  });

  it('wertet gleiche Änderungen nicht als Konflikt', () => {
    const r = mergeConfig(base, { ...base, options: ['gut', 'mittel'] }, { ...base, options: ['gut', 'mittel'] });
    expect(r).toEqual({ merged: { ...base, options: ['gut', 'mittel'] }, conflicts: [] });
  });

  it('behält ein gelöschtes Feld gelöscht, wenn die andere Seite es nicht änderte', () => {
    const { multi: _drop, ...mine } = base;
    const r = mergeConfig(base, mine, { ...base, question: 'B' });
    expect(r).toEqual({ merged: { question: 'B', options: ['gut', 'schlecht'] }, conflicts: [] });
  });

  it('meldet Löschen gegen Ändern als Konflikt', () => {
    const { multi: _drop, ...mine } = base;
    expect(mergeConfig(base, mine, { ...base, multi: true }).conflicts).toEqual(['multi']);
  });

  it('vergleicht verschachtelte Werte nach Inhalt, unabhängig von der Schlüsselreihenfolge', () => {
    const b = { board: { a: 1, b: [1, 2] } };
    expect(sameValue({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    const r = mergeConfig(b, { board: { b: [1, 2], a: 1 } }, { board: { a: 2, b: [1, 2] } });
    expect(r).toEqual({ merged: { board: { a: 2, b: [1, 2] } }, conflicts: [] });
  });

  it('liefert ohne eigene Änderung genau den fremden Stand', () => {
    const theirs = { question: 'Neu', options: ['x'] };
    expect(mergeConfig(base, base, theirs)).toEqual({ merged: theirs, conflicts: [] });
  });
});

/**
 * Nach dem Speichern liefert der Server den gespeicherten Stand – bereinigt (Texte ohne Leerraum am
 * Ende, Standardwerte) und ggf. mit Änderungen anderer zusammengeführt. `rebaseDraft` setzt den
 * Entwurf darauf um und bestimmt die Basis für das nächste Speichern.
 *
 * Was schiefgehen kann:
 *  - Weitertippen nach einem Leerzeichen gilt beim nächsten Speichern als Konflikt mit „jemand anderem“
 *    (Basis = Gesendetes mit Leerzeichen, Server hat es ohne)
 *  - seit dem Senden Getipptes geht verloren
 *  - das gerade getippte Leerzeichen verschwindet aus dem Eingabefeld (auch in Antwortoptionen)
 *  - Änderungen anderer an unberührten Feldern gehen verloren oder werden beim nächsten Speichern überschrieben
 *  - jemand anderes ändert ein Feld, das hier seit dem Senden ebenfalls geändert wurde: Das nächste
 *    Speichern überschreibt die fremde Änderung still, statt den Konflikt zu melden
 *  - ein seit dem Senden gelöschtes Feld kommt zurück
 *  - Sprechernotizen (Text statt Objekt) werden falsch behandelt
 */
describe('rebaseDraft', () => {
  it('meldet beim Weitertippen nach einem gekürzten Leerzeichen keinen Konflikt', () => {
    const base = { question: 'Wer', options: ['A', 'B'] };
    const sent = { question: 'Wer ist ', options: ['A', 'B'] };
    const saved = { question: 'Wer ist', options: ['A', 'B'] };
    const next = rebaseDraft(base, sent, { question: 'Wer ist da', options: ['A', 'B'] }, saved);
    expect(next.draft).toEqual({ question: 'Wer ist da', options: ['A', 'B'] });
    expect(mergeConfig(next.base, next.draft, saved).conflicts).toEqual([]);
  });

  it('meldet weiterhin einen Konflikt, wenn jemand anderes dasselbe Feld inzwischen geändert hat', () => {
    const base = { question: 'Q', title: 'T' };
    const sent = { question: 'Q', title: 'T2' };
    const saved = { question: 'QB', title: 'T2' }; // vom Server mit der fremden Änderung zusammengeführt
    const next = rebaseDraft(base, sent, { question: 'QA', title: 'T2' }, saved);
    expect(next.draft).toEqual({ question: 'QA', title: 'T2' });
    expect(mergeConfig(next.base, next.draft, saved).conflicts).toEqual(['question']);
  });

  it('behält das getippte Leerzeichen, wenn der Server nur gekürzt hat', () => {
    const sent = { question: 'Wer ist ', options: ['Rot ', 'Blau'] };
    const saved = { question: 'Wer ist', options: ['Rot', 'Blau'] };
    const next = rebaseDraft({ question: 'Wer', options: ['Rot', 'Blau'] }, sent, sent, saved);
    expect(next.draft).toEqual(sent);
    expect(next.base).toEqual(saved);
  });

  it('übernimmt Änderungen anderer an Feldern, die hier seit dem Senden niemand anfasste', () => {
    const sent = { question: 'Frage', options: ['A', 'B'], multiple: false };
    const saved = { question: 'Frage', options: ['A', 'B', 'C'], multiple: true };
    const next = rebaseDraft(sent, sent, { question: 'Frage?', options: ['A', 'B'], multiple: false }, saved);
    expect(next.draft).toEqual({ question: 'Frage?', options: ['A', 'B', 'C'], multiple: true });
    expect(mergeConfig(next.base, next.draft, saved)).toEqual({ merged: next.draft, conflicts: [] });
  });

  it('nimmt fremde Texte, die sich mehr als um Leerraum unterscheiden', () => {
    const sent = { title: 'Alt ' };
    expect(rebaseDraft(sent, sent, sent, { title: 'Neu' }).draft).toEqual({ title: 'Neu' });
  });

  it('behält ein seit dem Senden gelöschtes Feld gelöscht', () => {
    const sent = { a: 1, b: 2 };
    expect(rebaseDraft(sent, sent, { a: 1 }, { a: 1, b: 2 }).draft).toEqual({ a: 1 });
  });

  it('behandelt Text als Ganzes', () => {
    expect(rebaseDraft('Notiz', 'Notiz ', 'Notiz zwei', 'Notiz')).toEqual({ draft: 'Notiz zwei', base: 'Notiz' });
    expect(rebaseDraft('Notiz', 'Notiz ', 'Notiz ', 'Notiz').draft).toBe('Notiz ');
    expect(rebaseDraft('Notiz', 'Notiz', 'Notiz', 'Andere Notiz').draft).toBe('Andere Notiz');
  });
});
