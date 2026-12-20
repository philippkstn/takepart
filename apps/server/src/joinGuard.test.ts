import { describe, expect, it } from 'vitest';
import { addressKey, WindowCounter } from './joinGuard.ts';

describe('addressKey', () => {
  it('lässt IPv4 genau', () => {
    expect(addressKey('203.0.113.7')).toBe('203.0.113.7');
    expect(addressKey('203.0.113.8')).not.toBe(addressKey('203.0.113.7'));
  });

  it('fasst IPv6 auf das /64 zusammen', () => {
    expect(addressKey('2001:db8:1:2:aaaa::1')).toBe(addressKey('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(addressKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
  });

  it('trennt verschiedene /64 innerhalb eines /56', () => {
    expect(addressKey('2001:db8:1:200::1')).not.toBe(addressKey('2001:db8:1:201::1'));
  });

  it('versteht Kurzschreibweise, führende Nullen und Großbuchstaben', () => {
    expect(addressKey('2001:DB8:0:0::5')).toBe(addressKey('2001:0db8:0000:0000:0000:0000:0000:0001'));
    expect(addressKey('2001:db8::')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::1')).toBe('0:0:0:0::/64');
  });

  it('nimmt IPv4 in IPv6-Schreibweise als IPv4', () => {
    expect(addressKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('ignoriert die Zonen-Kennung', () => {
    expect(addressKey('fe80::1%eth0')).toBe(addressKey('fe80::2'));
  });

  it('gibt Unlesbares unverändert zurück', () => {
    expect(addressKey('')).toBe('');
    expect(addressKey('kein-ip')).toBe('kein-ip');
  });
});

describe('WindowCounter', () => {
  const MIN = 60_000;

  it('zählt innerhalb des Fensters', () => {
    const c = new WindowCounter(MIN, 6);
    for (let i = 0; i < 5; i++) c.add(1000 + i);
    expect(c.count(2000)).toBe(5);
  });

  it('vergisst nach Ablauf des Fensters alles', () => {
    const c = new WindowCounter(MIN, 6);
    for (let i = 0; i < 5; i++) c.add(0);
    expect(c.count(MIN + 10_000)).toBe(0);
  });

  it('lässt alte Teile nach und nach fallen (gleitend)', () => {
    const c = new WindowCounter(MIN, 6); // Teile à 10 s
    c.add(0);
    c.add(30_000);
    expect(c.count(59_999)).toBe(2);
    expect(c.count(65_000)).toBe(1);
    expect(c.count(95_000)).toBe(0);
  });

  it('übersteht lange Pausen und Zeitsprünge zurück', () => {
    const c = new WindowCounter(MIN, 6);
    c.add(0);
    expect(c.count(10 * MIN)).toBe(0);
    c.add(10 * MIN);
    expect(c.count(10 * MIN - 5000)).toBe(1);
  });
});
