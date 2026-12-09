import { describe, expect, it } from 'vitest';
import { formatPairingCode, normalizePairingCode, PAIRING_ALPHABET, PAIRING_LENGTH } from './addin.ts';

/*
 * Was beim Kopplungscode schiefgehen kann:
 * - Die Anzeige „ABCD-EFGH“ wird mit Bindestrich, Leerzeichen oder kleingeschrieben abgetippt → trotzdem erkannt
 * - Verwechselbare Zeichen (0/O, 1/I/L) kommen im Code gar nicht erst vor
 * - Zu kurz, zu lang, fremde Zeichen → abgelehnt (null), nie halb gültig an den Server
 */
describe('Kopplungscode', () => {
  it('erkennt den angezeigten Code mit Bindestrich, Leerzeichen und Kleinbuchstaben', () => {
    expect(normalizePairingCode(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(normalizePairingCode('AB CD EF GH')).toBe('ABCDEFGH');
  });

  it('enthält keine verwechselbaren Zeichen', () => {
    for (const ch of ['0', 'O', '1', 'I', 'L']) expect(PAIRING_ALPHABET.includes(ch)).toBe(false);
    expect(normalizePairingCode('ABCD-EFG0')).toBeNull();
  });

  it('lehnt falsche Länge und fremde Zeichen ab', () => {
    expect(normalizePairingCode('ABCDEFG')).toBeNull();
    expect(normalizePairingCode('ABCDEFGHJ')).toBeNull();
    expect(normalizePairingCode('ABCD-EFG!')).toBeNull();
    expect(normalizePairingCode('ÄBCD-EFGH')).toBeNull();
    expect(normalizePairingCode('')).toBeNull();
  });

  it('formatiert für die Anzeige in zwei Vierergruppen, die sich wieder einlesen lassen', () => {
    const code = PAIRING_ALPHABET.slice(0, PAIRING_LENGTH);
    expect(formatPairingCode(code)).toMatch(/^.{4}-.{4}$/);
    expect(normalizePairingCode(formatPairingCode(code))).toBe(code);
  });
});
