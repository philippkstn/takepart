import { describe, expect, it } from 'vitest';
import { clientNetwork, networkHash } from './network.ts';

describe('clientNetwork', () => {
  it('nimmt IPv4 vollständig', () => {
    expect(clientNetwork('203.0.113.7')).toBe('203.0.113.7');
  });

  it('behandelt IPv4 in IPv6-Schreibweise wie IPv4', () => {
    expect(clientNetwork('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientNetwork('::FFFF:203.0.113.7')).toBe('203.0.113.7');
  });

  it('kürzt IPv6 auf das /64-Netz', () => {
    expect(clientNetwork('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2');
  });

  it('Adressen im selben /64 ergeben dasselbe Netz, egal wie geschrieben', () => {
    const a = clientNetwork('2001:db8:1:2::9');
    expect(clientNetwork('2001:0DB8:0001:0002:ffff::1')).toBe(a);
    expect(clientNetwork('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(a);
  });

  it('andere /64-Netze unterscheiden sich', () => {
    expect(clientNetwork('2001:db8:1:3::9')).not.toBe(clientNetwork('2001:db8:1:2::9'));
  });

  it('füllt die Abkürzung :: im Präfix auf', () => {
    expect(clientNetwork('2001:db8::1')).toBe('2001:db8:0:0');
    expect(clientNetwork('::1')).toBe('0:0:0:0');
  });

  it('ignoriert die Zone und eine IPv4-Endung', () => {
    expect(clientNetwork('fe80::1%eth0')).toBe('fe80:0:0:0');
    expect(clientNetwork('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0');
  });

  it('nimmt Unlesbares unverändert statt nichts', () => {
    expect(clientNetwork('kaputt')).toBe('kaputt');
    expect(clientNetwork('1:2:3')).toBe('1:2:3');
  });
});

describe('networkHash', () => {
  const key = Buffer.from('geheim');

  it('liefert 32 Bytes und nie die Adresse selbst', () => {
    const h = networkHash(key, 1, '203.0.113.7');
    expect(h.length).toBe(32);
    expect(h.toString('latin1')).not.toContain('203.0.113.7');
  });

  it('ist gleich im selben /64 und derselben Durchführung', () => {
    expect(networkHash(key, 1, '2001:db8:1:2::9').equals(networkHash(key, 1, '2001:db8:1:2::77'))).toBe(true);
  });

  it('unterscheidet Durchführungen, Netze und Schlüssel', () => {
    const h = networkHash(key, 1, '203.0.113.7');
    expect(networkHash(key, 2, '203.0.113.7').equals(h)).toBe(false);
    expect(networkHash(key, 1, '203.0.113.8').equals(h)).toBe(false);
    expect(networkHash(Buffer.from('anders'), 1, '203.0.113.7').equals(h)).toBe(false);
  });

  it('liefert auch für Unlesbares einen Wert', () => {
    expect(networkHash(key, 1, '').length).toBe(32);
  });
});
