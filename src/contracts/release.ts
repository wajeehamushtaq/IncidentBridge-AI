/** Release resolver contracts (contracts/api/resolvers.md). All inputs are strict. */
import { z } from 'zod';
import { COMPLEXITIES, RELEASE_EVIDENCE_KINDS } from '../modules/release/domain/types';
import { RELEASE_STATES } from '../platform/workflow/machines';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);
const id = z.string().min(1).max(64);
const version = z.int().min(1);

export const changeProfileInput = z.strictObject({
  complexity: z.enum(COMPLEXITIES),
  hasDbMigration: z.boolean().nullable(),
  dbMigrationReversible: z.boolean().nullable(),
  requiredQaSuites: z.array(slug).max(10),
});

export const releaseCreateInput = z.strictObject({
  name: z.string().trim().min(3).max(120),
  description: z.string().max(2000).default(''),
  serviceIds: z.array(slug).min(1).max(20),
  jiraIssueKeys: z
    .array(
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/, 'Use Jira keys like NEX-123.'),
    )
    .max(20)
    .default([]),
  tags: z
    .array(z.string().regex(/^[a-z0-9-]{1,40}$/))
    .max(10)
    .default([]),
  changeProfile: changeProfileInput,
  plannedStart: z.iso.datetime().nullable().default(null),
});

export const evidenceInput = z.strictObject({
  kind: z.enum(RELEASE_EVIDENCE_KINDS),
  outcome: z.enum(['PASSED', 'FAILED', 'INFO']),
  suiteId: slug.optional(),
  summary: z.string().trim().min(1).max(2000),
  url: z
    .url({ protocol: /^https$/ })
    .max(500)
    .optional(),
});

export const releaseRef = z.strictObject({ releaseId: id });
export const releaseCommand = z.strictObject({ releaseId: id, expectedVersion: version });

export const RELEASE_INPUTS = {
  'release.formOptions': z.strictObject({}),
  'release.list': z.strictObject({
    status: z.enum(RELEASE_STATES).optional(),
    cursor: z.string().max(2000).optional(),
    limit: z.int().min(1).max(50).default(20),
  }),
  'release.get': releaseRef,
  'release.timeline': releaseRef,
  'release.create': releaseCreateInput,
  'release.addEvidence': z.strictObject({ releaseId: id, expectedVersion: version, evidence: evidenceInput }),
  'release.submitForAssessment': releaseCommand,
  'release.approve': releaseCommand,
  'release.reject': z.strictObject({
    releaseId: id,
    expectedVersion: version,
    reason: z.string().trim().min(10).max(1000),
  }),
  'release.cancel': z.strictObject({
    releaseId: id,
    expectedVersion: version,
    reason: z.string().trim().min(5).max(1000),
  }),
} as const;

export type ReleaseCreateInput = z.infer<typeof releaseCreateInput>;
export type EvidenceInput = z.infer<typeof evidenceInput>;
