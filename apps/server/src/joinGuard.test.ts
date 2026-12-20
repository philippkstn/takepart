import { describe, expect, it } from 'vitest';
import { addressKey, NewEntryBudget, WindowCounter } from './joinGuard.ts';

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

describe('NewEntryBudget', () => {
  const MIN = 60_000;

  it('lässt einen ganzen Saal hinter einer Firmen-IP auf einmal herein', () => {
    const b = new NewEntryBudget({ limit: 300, windowMs: MIN, parts: 12, maxKeys: 100 });
    for (let i = 0; i < 300; i++) expect(b.take('1:203.0.113.7', 1000)).toBe(0);
  });

  it('weist den Nächsten ab und nennt eine Wartezeit, nach der wieder Platz ist', () => {
    const b = new NewEntryBudget({ limit: 3, windowMs: MIN, parts: 12, maxKeys: 100 });
    for (let i = 0; i < 3; i++) b.take('k', 1000);
    const wait = b.take('k', 2000);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(MIN);
    // Nach der genannten Wartezeit klappt es tatsächlich
    expect(b.take('k', 2000 + wait)).toBe(0);
  });

  it('zählt Abgewiesene nicht mit (sonst sperrte Wiederholen sich selbst)', () => {
    const b = new NewEntryBudget({ limit: 2, windowMs: MIN, parts: 12, maxKeys: 100 });
    b.take('k', 0);
    b.take('k', 0);
    for (let i = 0; i < 50; i++) expect(b.take('k', 1000)).toBeGreaterThan(0);
    expect(b.take('k', MIN + 1000)).toBe(0);
  });

  it('trennt Netze und Durchführungen', () => {
    const b = new NewEntryBudget({ limit: 1, windowMs: MIN, parts: 12, maxKeys: 100 });
    expect(b.take('1:a', 0)).toBe(0);
    expect(b.take('1:a', 0)).toBeGreaterThan(0);
    expect(b.take('1:b', 0)).toBe(0);
    expect(b.take('2:a', 0)).toBe(0);
  });

  it('bleibt bei vielen Netzen begrenzt und vergisst zuerst die abgelaufenen', () => {
    const b = new NewEntryBudget({ limit: 1, windowMs: MIN, parts: 12, maxKeys: 3 });
    b.take('alt', 0);
    b.take('a', 2 * MIN);
    b.take('b', 2 * MIN);
    b.take('c', 2 * MIN); // verdrängt „alt“ (abgelaufen), nicht die frischen
    expect(b.size).toBeLessThanOrEqual(3);
    expect(b.take('a', 2 * MIN)).toBeGreaterThan(0);
    expect(b.take('b', 2 * MIN)).toBeGreaterThan(0);
  });

  it('verdrängt bei lauter frischen Netzen das älteste, die Größe bleibt fest', () => {
    const b = new NewEntryBudget({ limit: 1, windowMs: MIN, parts: 12, maxKeys: 3 });
    for (let i = 0; i < 100; i++) b.take(`n${i}`, i);
    expect(b.size).toBe(3);
    expect(b.take('n99', 200)).toBeGreaterThan(0);
  });

  it('übersteht eine zurückspringende Uhr', () => {
    const b = new NewEntryBudget({ limit: 1, windowMs: MIN, parts: 12, maxKeys: 100 });
    b.take('k', 10 * MIN);
    expect(b.take('k', 10 * MIN - 30_000)).toBeGreaterThan(0);
  });
});
