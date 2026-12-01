/** Mitigation and response-task resolver contracts (contracts/api/resolvers.md). Strict inputs. */
import { z } from 'zod';
import { MITIGATION_TYPES } from '../modules/mitigation/domain/mitigation';

const id = z.string().min(1).max(200);
const version = z.int().min(1);

export const MITIGATION_INPUTS = {
  'incident.tasks': z.strictObject({ incidentId: id }),
  'incident.syncTasks': z.strictObject({ incidentId: id }),
  'mitigation.list': z.strictObject({ incidentId: id }),
  'mitigation.propose': z.strictObject({
    incidentId: id,
    type: z.enum(MITIGATION_TYPES),
    description: z.string().trim().min(5).max(2000),
    riskNote: z.string().max(1000).default(''),
    evidenceRefs: z.array(id).max(20).default([]),
  }),
  'mitigation.approve': z.strictObject({ mitigationId: id, expectedVersion: version }),
  'mitigation.reject': z.strictObject({
    mitigationId: id,
    expectedVersion: version,
    reason: z.string().trim().min(10).max(1000),
  }),
  'mitigation.cancel': z.strictObject({
    mitigationId: id,
    expectedVersion: version,
    reason: z.string().trim().min(5).max(1000),
  }),
  'mitigation.startExecution': z.strictObject({ mitigationId: id, expectedVersion: version }),
  'mitigation.recordExecution': z.strictObject({
    mitigationId: id,
    expectedVersion: version,
    outcome: z.enum(['SUCCESS', 'FAILURE']),
    summary: z.string().trim().min(1).max(1000),
  }),
} as const;
