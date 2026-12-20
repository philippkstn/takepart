import { describe, expect, it } from 'vitest';
import { looksLikeSentence, validateTerm } from './words.ts';

/*
 * Wie der Satz-Hinweis der Wortwolke falsch liegen kann:
 *
 * 1. Kurze Begriffe mit Zeichen dazwischen („Mensch > Maschine“, „Work-Life Balance“) werden gewarnt.
 * 2. Leerzeichen am Anfang/Ende (beim Tippen, Autokorrektur) zählen mit und warnen zu früh.
 * 3. Doppelte Leerzeichen zwischen zwei Wörtern („Mensch  Maschine“) zählen als mehrere.
 * 4. Tabs, Zeilenumbrüche oder geschützte Leerzeichen (iOS-Autokorrektur, kopierter Text)
 *    werden nicht als Leerraum erkannt – ein Satz damit bleibt ohne Hinweis.
 * 5. Satzzeichen am Rand („- Mensch > Maschine“) werden mitgezählt, obwohl der Server sie entfernt –
 *    Hinweis und Speichern widersprechen sich.
 * 6. Ein echter Satz ab vier Wörtern bleibt ohne Hinweis.
 * 7. Leere Eingabe oder nur Leerraum warnt.
 * 8. Hinweis und Server-Grenze („höchstens drei Wörter“) laufen auseinander.
 */

describe('looksLikeSentence', () => {
  it('lässt kurze Begriffe mit bis zu drei Teilen durch (1)', () => {
    expect(looksLikeSentence('Vertrauen')).toBe(false);
    expect(looksLikeSentence('Mensch > Maschine')).toBe(false);
    expect(looksLikeSentence('Work-Life Balance')).toBe(false);
    expect(looksLikeSentence('Künstliche Intelligenz')).toBe(false);
  });

  it('zählt Leerraum am Rand nicht (2)', () => {
    expect(looksLikeSentence('  Mensch > Maschine  ')).toBe(false);
    expect(looksLikeSentence('Mensch > Maschine ')).toBe(false);
  });

  it('zählt aufeinanderfolgenden Leerraum als ein Leerzeichen (3)', () => {
    expect(looksLikeSentence('Mensch   >   Maschine')).toBe(false);
  });

  it('erkennt Tabs, Umbrüche und geschützte Leerzeichen als Leerraum (4)', () => {
    expect(looksLikeSentence('ich\tfinde\tdas gut')).toBe(true);
    expect(looksLikeSentence('ich\u00a0finde\u00a0das\u00a0gut')).toBe(true);
    expect(looksLikeSentence('ich finde\ndas gut')).toBe(true);
    expect(looksLikeSentence('Mensch\u00a0>\u00a0Maschine')).toBe(false);
  });

  it('ignoriert Satzzeichen am Rand wie beim Speichern (5)', () => {
    expect(looksLikeSentence('- Mensch > Maschine')).toBe(false);
    expect(looksLikeSentence('„Mensch > Maschine“ !')).toBe(false);
  });

  it('warnt bei Sätzen ab vier Wörtern (6)', () => {
    expect(looksLikeSentence('Ich finde das gut')).toBe(true);
    expect(looksLikeSentence('Mehr Zeit für die Familie haben')).toBe(true);
  });

  it('warnt nicht bei leerer Eingabe (7)', () => {
    expect(looksLikeSentence('')).toBe(false);
    expect(looksLikeSentence('   ')).toBe(false);
  });

  it('warnt genau dann, wenn der Server den Begriff ablehnen würde (8)', () => {
    for (const input of ['a b c', 'a b c d', ' a  b\tc ', '- a b c -', 'a b c d e f']) {
      const rejected = !validateTerm(input).ok;
      expect(looksLikeSentence(input)).toBe(rejected);
    }
  });
});
