/**
 * Kopplung des PowerPoint-Add-ins mit einer Präsentation: Der Editor zeigt einen
 * kurzen Code, im Add-in wird er eingetippt. Ohne verwechselbare Zeichen (0/O, 1/I/L),
 * acht Stellen (31^8 ≈ 850 Mrd.) – zusammen mit Ablauf nach zehn Minuten, einmaliger
 * Verwendung und Rate-Limit beim Einlösen nicht zu erraten.
 */
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_LENGTH = 8;
/** Gültigkeit eines Codes */
export const PAIRING_MINUTES = 10;

/** Eingabe aus dem Add-in → Code wie gespeichert, oder `null`, wenn er so nicht stimmen kann */
export function normalizePairingCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== PAIRING_LENGTH) return null;
  return [...code].every((ch) => PAIRING_ALPHABET.includes(ch)) ? code : null;
}

/** Anzeige in zwei Vierergruppen, z. B. „ABCD-EFGH“ */
export const formatPairingCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** Verbindung eines Add-ins (Editor-Ansicht, ohne Token) */
export interface AddinLink {
  id: number;
  /** Gerät/Plattform, wie das Add-in sie beim Koppeln meldet */
  device: string | null;
  connectedAt: string;
  lastUsedAt: string | null;
}
