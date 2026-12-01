/**
 * Custom Entity Store index definitions. They MUST mirror `app.storage.entities` in manifest.yml.
 * The in-memory adapter uses them to behave like Forge, and tests/contract/manifest.test.ts checks they match the manifest.
 */
export interface IndexDef {
  partition: string[];
  range: string;
}

export const ENTITY_INDEXES: Record<string, Record<string, IndexDef>> = {
  orgconfig: { updatedAt: { partition: [], range: 'updatedAt' } },
  selftest: { updatedAt: { partition: [], range: 'updatedAt' } },
  release: {
    'by-updated': { partition: [], range: 'updatedAt' },
    'by-status-updated': { partition: ['status'], range: 'updatedAt' },
  },
  audit: {
    'by-correlation-at': { partition: ['correlationId'], range: 'at' },
    'by-target-at': { partition: ['targetId'], range: 'at' },
    'by-at': { partition: [], range: 'at' },
  },
};
