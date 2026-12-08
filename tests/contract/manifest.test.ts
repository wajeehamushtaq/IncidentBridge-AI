import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  checkEntityValue,
  ENTITY_SCHEMAS,
  LEGACY_ENTITY_SCHEMAS,
} from '../../src/integrations/entity-indexes';

const ALL_SCHEMAS = { ...ENTITY_SCHEMAS, ...LEGACY_ENTITY_SCHEMAS };

interface ManifestEntity {
  name: string;
  attributes: Record<string, { type: string }>;
  indexes: (string | { name: string; partition?: string[]; range: string[] })[];
}

const manifest = parse(readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8')) as {
  app: { storage: { entities: ManifestEntity[] }; runtime: { name: string } };
  modules: Record<string, unknown>;
  permissions: { scopes: string[] };
};
const entities = manifest.app.storage.entities;

describe('manifest.yml contract', () => {
  it('declares exactly the entities the code uses, with identical attribute types', () => {
    expect(entities.map((e) => e.name).sort()).toEqual(Object.keys(ALL_SCHEMAS).sort());
    for (const e of entities) {
      const attrs = Object.fromEntries(Object.entries(e.attributes).map(([k, v]) => [k, v.type]));
      expect(attrs, e.name).toEqual(ALL_SCHEMAS[e.name]?.attributes);
    }
  });

  it('declares identical indexes', () => {
    for (const e of entities) {
      const idx = Object.fromEntries(
        e.indexes.map((i) =>
          typeof i === 'string'
            ? [i, { partition: [], range: i }]
            : [i.name, { partition: i.partition ?? [], range: i.range[0] }],
        ),
      );
      expect(idx, e.name).toEqual(ALL_SCHEMAS[e.name]?.indexes);
    }
  });

  it('respects platform limits (<=20 entities, <=7 indexes, <=50 attributes, names <=30 chars)', () => {
    expect(entities.length).toBeLessThanOrEqual(20);
    for (const e of entities) {
      expect(e.indexes.length).toBeLessThanOrEqual(7);
      expect(Object.keys(e.attributes).length).toBeLessThanOrEqual(50);
      for (const a of Object.keys(e.attributes)) expect(a.length).toBeLessThanOrEqual(30);
    }
  });

  it('uses the Node 24 runtime and least-privilege scopes', () => {
    expect(manifest.app.runtime.name).toBe('nodejs24.x');
    expect(manifest.permissions.scopes.sort()).toEqual([
      // Teamwork Graph (Preview), read-only, used asUser for the Incident Context Graph: 2 object types only.
      'read:graph:deployment:external',
      'read:graph:pull-request:external',
      'read:jira-user',
      'read:jira-work',
      'storage:app',
      'write:jira-work',
    ]);
    // No write or broad graph scopes (least privilege).
    expect(
      manifest.permissions.scopes.filter((s) => s.startsWith('write:graph') || s === 'read:graph:jira'),
    ).toEqual([]);
  });
});

describe('entity value type checks (mirror of Forge, verified on site)', () => {
  it('rejects millisecond timestamps in integer attributes (the 2026-12-01 site failure)', () => {
    expect(
      checkEntityValue('configuration', { version: 1, updatedAt: '2026-12-01T00:00:00.000Z', payload: {} }),
    ).toEqual([]);
    expect(checkEntityValue('releases', { version: Date.now() })).toEqual([
      expect.stringContaining('Data type for property "version" is defined as "integer"'),
    ]);
    expect(checkEntityValue('configuration', { updatedAt: 123 })[0]).toMatch(/"string"/);
  });

  it('rejects empty-string attribute values (verified on site)', () => {
    expect(checkEntityValue('deployments', { completedAt: '' })[0]).toMatch(/empty string/);
  });

  it('refuses writes to legacy entities', () => {
    expect(checkEntityValue('orgconfig', { version: 1 })[0]).toMatch(/legacy/);
  });

  it('rejects undeclared attributes and entities', () => {
    expect(checkEntityValue('releases', { extra: 1 })[0]).toMatch(/not a declared attribute/);
    expect(checkEntityValue('nope', {})[0]).toMatch(/Unknown entity/);
  });
});

describe('manifest module keys', () => {
  it('are unique across all modules (Forge lint rule valid-module-required)', () => {
    const keys = Object.values(manifest.modules).flatMap((mods) =>
      (mods as { key: string }[]).map((m) => m.key),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });
});
