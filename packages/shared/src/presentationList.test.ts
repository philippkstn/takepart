import { describe, expect, it } from 'vitest';
import { daysUntilPurge, matchesSearch, TRASH_DAYS } from './presentationList.ts';

const item = { title: 'Übungs-Workshop Kick-off', ownerName: 'Maria', brandName: 'Stadtwerke' };

describe('matchesSearch – Präsentationen auf der Startseite finden', () => {
  it('leere Suche zeigt alles', () => {
    expect(matchesSearch(item, '')).toBe(true);
    expect(matchesSearch(item, '   ')).toBe(true);
  });
  it('Groß-/Kleinschreibung und Umlaute egal (auch ohne Umlaut getippt)', () => {
    expect(matchesSearch(item, 'übung')).toBe(true);
    expect(matchesSearch(item, 'UBUNG')).toBe(true);
  });
  it('mehrere Wörter: jedes muss irgendwo vorkommen, Reihenfolge egal', () => {
    expect(matchesSearch(item, 'kick workshop')).toBe(true);
    expect(matchesSearch(item, 'kick retro')).toBe(false);
  });
  it('findet auch über Eigentümer und Branding', () => {
    expect(matchesSearch(item, 'maria')).toBe(true);
    expect(matchesSearch(item, 'stadtwerke kick')).toBe(true);
  });
  it('fehlende Felder brechen nichts', () => {
    expect(matchesSearch({ title: 'Retro', ownerName: null, brandName: null }, 'maria')).toBe(false);
  });
});

describe('daysUntilPurge – wann der Papierkorb endgültig löscht', () => {
  const day = 24 * 60 * 60 * 1000;
  const deleted = Date.UTC(2026, 0, 1, 12);
  it(`frisch gelöscht: ${TRASH_DAYS} Tage`, () => {
    expect(daysUntilPurge(new Date(deleted).toISOString(), deleted)).toBe(TRASH_DAYS);
  });
  it('angebrochene Tage zählen als ganzer Tag (nie „0 Tage“, solange es noch da ist)', () => {
    expect(daysUntilPurge(new Date(deleted).toISOString(), deleted + (TRASH_DAYS - 1) * day + 1)).toBe(1);
  });
  it('überfällig (Aufräumen läuft nur alle paar Stunden): 0, nie negativ', () => {
    expect(daysUntilPurge(new Date(deleted).toISOString(), deleted + (TRASH_DAYS + 2) * day)).toBe(0);
  });
});
