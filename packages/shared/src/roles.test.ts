import { describe, expect, it } from 'vitest';
import { can } from './editing.ts';

describe('Rechte der geteilten Rollen', () => {
  it('Ansehen kann nur ansehen – nicht duplizieren, bearbeiten oder durchführen', () => {
    expect(can('view', 'view')).toBe(true);
    expect(can('view', 'duplicate')).toBe(false);
    expect(can('view', 'edit')).toBe(false);
    expect(can('view', 'host')).toBe(false);
  });

  it('Moderieren kann durchführen und duplizieren, aber nicht bearbeiten', () => {
    expect(can('host', 'host')).toBe(true);
    expect(can('host', 'duplicate')).toBe(true);
    expect(can('host', 'edit')).toBe(false);
  });

  it('Bearbeiten kann bearbeiten und duplizieren, aber nicht durchführen', () => {
    expect(can('edit', 'edit')).toBe(true);
    expect(can('edit', 'duplicate')).toBe(true);
    expect(can('edit', 'host')).toBe(false);
  });

  it('Bearbeiten & Moderieren kann beides, aber nicht löschen oder teilen', () => {
    for (const p of ['view', 'duplicate', 'edit', 'host'] as const) expect(can('edit_host', p)).toBe(true);
    expect(can('edit_host', 'owner')).toBe(false);
  });

  it('nur der Eigentümer löscht und teilt', () => {
    expect(can('owner', 'owner')).toBe(true);
    for (const role of ['view', 'edit', 'host', 'edit_host'] as const) expect(can(role, 'owner')).toBe(false);
  });

  it('ohne Zugriff gar nichts', () => {
    expect(can(null, 'view')).toBe(false);
  });
});
