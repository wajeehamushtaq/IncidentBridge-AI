/** Recovery, learning, policy proposal and audit resolver contracts (strict inputs). */
import { z } from 'zod';

const id = z.string().min(1).max(200);
const version = z.int().min(1);
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);

export const LEARNING_INPUTS = {
  'incident.skipMitigation': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    reason: z.string().trim().min(10).max(1000),
  }),
  'incident.submitRecoveryCheck': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    checkId: z.string().min(1).max(100),
    outcome: z.enum(['PASSED', 'FAILED']),
    summary: z.string().trim().min(3).max(1000),
    url: z
      .url({ protocol: /^https$/ })
      .max(500)
      .optional(),
  }),
  'incident.confirmRestoration': z.strictObject({ incidentId: id, expectedVersion: version }),
  'incident.close': z.strictObject({ incidentId: id, expectedVersion: version }),
  'incident.reopen': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    reason: z.string().trim().min(10).max(1000),
  }),

  'postmortem.get': z.strictObject({ incidentId: id }),
  'postmortem.generate': z.strictObject({ incidentId: id }),
  'postmortem.update': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    patch: z.strictObject({
      summary: z.string().max(4000).optional(),
      impact: z.string().max(2000).optional(),
      confirmedRootCause: z.string().max(2000).optional(),
      contributingFactors: z.array(z.string().max(500)).max(20).optional(),
      tags: z
        .array(z.string().regex(/^[a-z0-9-]{1,40}$/))
        .max(10)
        .optional(),
      preventionActions: z
        .array(
          z.strictObject({
            id: z.string().max(64).optional(),
            title: z.string().trim().min(5).max(250),
            serviceId: slug,
            releaseRequirement: z
              .strictObject({
                evidenceKind: z.enum(['LOAD_TEST', 'QA_RESULT', 'ROLLBACK_PLAN']),
                tagsAny: z.array(z.string().regex(/^[a-z0-9-]{1,40}$/)).max(5),
              })
              .nullable(),
          }),
        )
        .max(10)
        .optional(),
    }),
  }),
  'postmortem.publish': z.strictObject({ incidentId: id, expectedVersion: version }),

  'policyProposal.list': z.strictObject({}),
  'policyProposal.activate': z.strictObject({ proposalId: id, expectedConfigVersion: z.int().min(1) }),
  'policyProposal.reject': z.strictObject({ proposalId: id, reason: z.string().trim().min(10).max(1000) }),

  'audit.listGlobal': z.strictObject({ cursor: z.string().max(2000).optional() }),
  'audit.verifyChain': z.strictObject({ correlationId: z.string().min(1).max(200) }),
} as const;
