/**
 * Custom Entity Store schema mirror. It MUST match `app.storage.entities` in manifest.yml
 * (enforced by tests/contract/manifest.test.ts).
 * The in-memory adapter enforces these attribute types the way Forge does, so a type mistake fails
 * in unit tests before it reaches the site. Forge `integer` is 32-bit (verified on site 2026-12-01).
 *
 * Entity names were changed on 2026-12-01 (orgconfig, audit, release, selftest became configuration, auditlog,
 * releases, diagnostics) because Forge refuses attribute type changes on deployed entities. The old entities never
 * held data.
 */
export type AttributeType = 'string' | 'integer' | 'float' | 'boolean' | 'any';

export interface IndexDef {
  partition: string[];
  range: string;
}

export interface EntityDef {
  attributes: Record<string, AttributeType>;
  indexes: Record<string, IndexDef>;
}

const versioned = { version: 'integer', updatedAt: 'string', payload: 'any' } as const;

export const ENTITY_SCHEMAS: Record<string, EntityDef> = {
  configuration: {
    attributes: { ...versioned },
    indexes: { updatedAt: { partition: [], range: 'updatedAt' } },
  },
  diagnostics: {
    attributes: { ...versioned },
    indexes: { updatedAt: { partition: [], range: 'updatedAt' } },
  },
  releases: {
    attributes: { ...versioned, status: 'string', band: 'string', primaryServiceId: 'string' },
    indexes: {
      'by-updated': { partition: [], range: 'updatedAt' },
      'by-status-updated': { partition: ['status'], range: 'updatedAt' },
    },
  },
  incidents: {
    attributes: {
      ...versioned,
      status: 'string',
      severity: 'string',
      open: 'string',
      primaryServiceId: 'string',
    },
    indexes: {
      'by-updated': { partition: [], range: 'updatedAt' },
      'by-status-updated': { partition: ['status'], range: 'updatedAt' },
      'by-open-updated': { partition: ['open'], range: 'updatedAt' },
    },
  },
  deployments: {
    attributes: { ...versioned, serviceId: 'string', releaseId: 'string', completedAt: 'string' },
    indexes: {
      'by-service-updated': { partition: ['serviceId'], range: 'updatedAt' },
      'by-release-updated': { partition: ['releaseId'], range: 'updatedAt' },
    },
  },
  tasks: {
    attributes: { ...versioned, incidentId: 'string', teamId: 'string', status: 'string' },
    indexes: {
      'by-incident-updated': { partition: ['incidentId'], range: 'updatedAt' },
      'by-status-updated': { partition: ['status'], range: 'updatedAt' },
    },
  },
  mitigations: {
    attributes: { ...versioned, incidentId: 'string', status: 'string' },
    indexes: {
      'by-incident-updated': { partition: ['incidentId'], range: 'updatedAt' },
      'by-status-updated': { partition: ['status'], range: 'updatedAt' },
    },
  },
  postmortems: {
    attributes: { ...versioned, status: 'string', publishedAt: 'string' },
    indexes: { 'by-status-published': { partition: ['status'], range: 'publishedAt' } },
  },
  proposals: {
    attributes: { ...versioned, status: 'string' },
    indexes: { 'by-status-updated': { partition: ['status'], range: 'updatedAt' } },
  },
  auditheads: {
    attributes: { ...versioned },
    indexes: { updatedAt: { partition: [], range: 'updatedAt' } },
  },
  auditlog: {
    attributes: {
      at: 'string',
      correlationId: 'string',
      targetId: 'string',
      action: 'string',
      outcome: 'string',
      payload: 'any',
    },
    indexes: {
      'by-correlation-at': { partition: ['correlationId'], range: 'at' },
      'by-target-at': { partition: ['targetId'], range: 'at' },
      'by-at': { partition: [], range: 'at' },
    },
  },
};

/**
 * Legacy entities that must stay declared exactly as first deployed (Forge refuses removal or retyping).
 * They are never written: checkEntityValue rejects any write to them.
 */
const legacyVersioned = { version: 'integer', updatedAt: 'integer', payload: 'any' } as const;
export const LEGACY_ENTITY_SCHEMAS: Record<string, EntityDef> = {
  orgconfig: {
    attributes: { ...legacyVersioned },
    indexes: { updatedAt: { partition: [], range: 'updatedAt' } },
  },
  audit: {
    attributes: {
      at: 'integer',
      correlationId: 'string',
      targetId: 'string',
      action: 'string',
      outcome: 'string',
      payload: 'any',
    },
    indexes: {
      'by-correlation-at': { partition: ['correlationId'], range: 'at' },
      'by-target-at': { partition: ['targetId'], range: 'at' },
      'by-at': { partition: [], range: 'at' },
    },
  },
  release: {
    attributes: { ...legacyVersioned, status: 'string', band: 'string', primaryServiceId: 'string' },
    indexes: {
      'by-updated': { partition: [], range: 'updatedAt' },
      'by-status-updated': { partition: ['status'], range: 'updatedAt' },
    },
  },
  selftest: {
    attributes: { ...legacyVersioned },
    indexes: { updatedAt: { partition: [], range: 'updatedAt' } },
  },
};

export const ENTITY_INDEXES: Record<string, Record<string, IndexDef>> = Object.fromEntries(
  Object.entries(ENTITY_SCHEMAS).map(([name, def]) => [name, def.indexes]),
);

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

/** Returns violations of the Forge attribute typing rules for one entity value (empty = valid). */
export function checkEntityValue(entityName: string, value: Record<string, unknown>): string[] {
  if (LEGACY_ENTITY_SCHEMAS[entityName]) return [`Entity '${entityName}' is legacy and must not be written.`];
  const def = ENTITY_SCHEMAS[entityName];
  if (!def) return [`Unknown entity '${entityName}' (not declared in manifest.yml).`];
  const problems: string[] = [];
  for (const [attr, v] of Object.entries(value)) {
    const type = def.attributes[attr];
    if (!type) {
      problems.push(`${entityName}.${attr} is not a declared attribute.`);
      continue;
    }
    if (v === undefined || v === null || type === 'any') continue;
    if (v === '') {
      // Verified on site 2026-12-01: empty-string attribute values are rejected (UNPROCESSABLE_ENTITY).
      problems.push(`Property "${attr}" must not be an empty string (omit it instead).`);
      continue;
    }
    const ok =
      (type === 'string' && typeof v === 'string') ||
      (type === 'boolean' && typeof v === 'boolean') ||
      (type === 'float' && typeof v === 'number' && Number.isFinite(v)) ||
      (type === 'integer' && Number.isInteger(v) && (v as number) >= INT32_MIN && (v as number) <= INT32_MAX);
    if (!ok)
      problems.push(`Data type for property "${attr}" is defined as "${type}" (got ${JSON.stringify(v)}).`);
  }
  return problems;
}
