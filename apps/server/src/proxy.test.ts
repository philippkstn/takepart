import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import { proxyTrust } from './proxy.ts';

/** Welche IP sieht die App, wenn `remoteAddress` mit diesem X-Forwarded-For ankommt? */
async function seenIp(hops: number, trusted: string | undefined, remoteAddress: string, forwarded?: string) {
  const app = Fastify({ trustProxy: proxyTrust(hops, trusted) });
  app.get('/', (request) => ({ ip: request.ip }));
  const res = await app.inject({
    method: 'GET',
    url: '/',
    remoteAddress,
    headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  });
  await app.close();
  return (res.json() as { ip: string }).ip;
}

const BASE = { DB_USER: 'u', DB_NAME: 'n' };

describe('Vertrauenswürdige Proxys', () => {
  it('lassen einen direkt verbundenen Client seine IP nicht per X-Forwarded-For wählen', async () => {
    expect(await seenIp(1, '127.0.0.1', '203.0.113.9', '10.0.0.1')).toBe('203.0.113.9');
    expect(await seenIp(2, '127.0.0.1,198.51.100.0/24', '203.0.113.9', '10.0.0.1, 198.51.100.7')).toBe('203.0.113.9');
  });

  it('übernehmen die Client-IP vom eingetragenen Proxy', async () => {
    expect(await seenIp(1, '127.0.0.1', '127.0.0.1', '203.0.113.9')).toBe('203.0.113.9');
    expect(await seenIp(1, '::1', '::1', '2001:db8::5')).toBe('2001:db8::5');
    expect(await seenIp(1, '10.0.0.0/8', '10.1.2.3', '203.0.113.9')).toBe('203.0.113.9');
  });

  it('nehmen IPv4-Einträge auch für IPv4-gemappte IPv6-Adressen', async () => {
    expect(await seenIp(1, '127.0.0.1', '::ffff:127.0.0.1', '203.0.113.9')).toBe('203.0.113.9');
    expect(await seenIp(1, '172.16.0.0/12', '::ffff:172.18.0.4', '203.0.113.9')).toBe('203.0.113.9');
  });

  it('prüfen jeden Hop, nicht nur den ersten', async () => {
    // Kette: Client → (gefälschter) 2. Proxy → echter Proxy 127.0.0.1 → App
    expect(await seenIp(2, '127.0.0.1,198.51.100.0/24', '127.0.0.1', '10.0.0.1, 203.0.113.9')).toBe('203.0.113.9');
    expect(await seenIp(2, '127.0.0.1,198.51.100.0/24', '127.0.0.1', '203.0.113.9, 198.51.100.7')).toBe('203.0.113.9');
  });

  it('glauben nie mehr Hops als eingestellt', async () => {
    expect(await seenIp(1, '*', '127.0.0.1', '10.0.0.1, 203.0.113.9')).toBe('203.0.113.9');
    expect(await seenIp(2, '*', '127.0.0.1', '10.0.0.1, 203.0.113.9')).toBe('10.0.0.1');
  });

  it('vertrauen mit * jeder Adresse (bisheriges Verhalten)', async () => {
    expect(await seenIp(1, '*', '203.0.113.9', '10.0.0.1')).toBe('10.0.0.1');
  });

  it('ignorieren X-Forwarded-For ganz bei 0 Hops', async () => {
    expect(await seenIp(0, undefined, '203.0.113.9', '10.0.0.1')).toBe('203.0.113.9');
    expect(await seenIp(0, '*', '127.0.0.1', '10.0.0.1')).toBe('127.0.0.1');
  });

  it('halten Unsinn im Header aus', async () => {
    expect(await seenIp(2, '127.0.0.1', '127.0.0.1', 'kein-ip, 1.2.3.4:80')).toBe('1.2.3.4:80');
    expect(proxyTrust(2, '127.0.0.1')('kein-ip', 1)).toBe(false);
    expect(proxyTrust(2, '127.0.0.1')('', 0)).toBe(false);
  });

  it('lehnen ungültige Einträge ab', () => {
    for (const bad of ['nix', '10.0.0.0/33', '::1/129', '1.2.3', '127.0.0.1,,', '*,127.0.0.1', '10.0.0.0/x', ' , '])
      expect(() => proxyTrust(1, bad), bad).toThrow(/TRUSTED_PROXIES/);
    expect(() => proxyTrust(1, ' 127.0.0.1 , ::1 ')).not.toThrow();
  });
});

describe('Konfiguration der Proxys', () => {
  it('verweigert den Start in Produktion mit Proxy-Hops, aber ohne TRUSTED_PROXIES', () => {
    expect(() => loadConfig({ ...BASE, NODE_ENV: 'production' })).toThrow(/TRUSTED_PROXIES/);
    expect(() => loadConfig({ ...BASE, NODE_ENV: 'production', TRUST_PROXY_HOPS: '2' })).toThrow(/TRUSTED_PROXIES/);
  });

  it('startet ohne TRUSTED_PROXIES, wenn kein Proxy davor sitzt', () => {
    const config = loadConfig({ ...BASE, NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' });
    expect(config.trustProxy('127.0.0.1', 0)).toBe(false);
  });

  it('verweigert den Start bei ungültigen TRUSTED_PROXIES', () => {
    expect(() => loadConfig({ ...BASE, NODE_ENV: 'production', TRUSTED_PROXIES: 'localhost' })).toThrow(/TRUSTED_PROXIES/);
  });

  it('nimmt in der Entwicklung ohne Angabe nur Loopback (Vite-Proxy)', () => {
    const config = loadConfig({ ...BASE });
    expect(config.trustProxy('127.0.0.1', 0)).toBe(true);
    expect(config.trustProxy('::1', 0)).toBe(true);
    expect(config.trustProxy('203.0.113.9', 0)).toBe(false);
  });

  it('prüft die Proxys nicht für die Migrationen', () => {
    expect(() => loadConfig({ ...BASE, NODE_ENV: 'production' }, { proxies: false })).not.toThrow();
  });
});
