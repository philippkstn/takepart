import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import type { Config } from './config.ts';

/**
 * Netz eines Geräts für „Wiederkommen unter demselben Namen“: IPv4 vollständig, IPv6 nur das
 * /64-Präfix (Handys wechseln ihre IPv6-Adresse innerhalb des /64). Unlesbares bleibt, wie es ist.
 */
export function clientNetwork(ip: string): string {
  const addr = ip.trim().toLowerCase().replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (mapped && isIPv4(mapped[1]!)) return mapped[1]!;
  if (isIPv4(addr) || !isIPv6(addr)) return addr;
  // Eine IPv4-Endung zählt als zwei Gruppen, betrifft aber nie das /64-Präfix.
  const v6 = addr.replace(/(\d+\.\d+\.\d+\.\d+)$/, '0:0');
  const [head = '', tail] = v6.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  return groups
    .slice(0, 4)
    .map((g) => (parseInt(g, 16) || 0).toString(16))
    .join(':');
}

/** HMAC-SHA256 über Durchführung und Netz – nie die Adresse selbst in der Datenbank, nie über Durchführungen verknüpfbar. */
export function networkHash(key: Buffer, runId: number, ip: string): Buffer {
  return createHmac('sha256', key).update(`${runId}\n${clientNetwork(ip)}`).digest();
}

/**
 * Schlüssel für `networkHash`. Es gibt kein eigenes Server-Geheimnis; das Datenbank-Passwort steht
 * nicht in der Datenbank selbst, ein Abzug der Tabellen verrät die Netze also nicht ohne Weiteres.
 * Ändert es sich, lassen sich Einträge offener Durchführungen nicht mehr übernehmen (sicher, nicht offen).
 */
export function networkKey(config: Pick<Config, 'DB_PASSWORD' | 'DB_NAME' | 'APP_ORIGIN'>): Buffer {
  return createHmac('sha256', 'takepart:participant-network').update(`${config.DB_PASSWORD}\n${config.DB_NAME}\n${config.APP_ORIGIN}`).digest();
}
