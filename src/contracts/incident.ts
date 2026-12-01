/** Incident resolver contracts (contracts/api/resolvers.md). All inputs are strict. */
import { z } from 'zod';
import { HYPOTHESIS_TYPES, INCIDENT_EVIDENCE_KINDS } from '../modules/incident/domain/types';
import { SEVERITIES } from '../platform/configuration/schema';
import { INCIDENT_STATES } from '../platform/workflow/machines';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);
const id = z.string().min(1).max(64);
const version = z.int().min(1);
const accountId = z.string().min(1).max(128);

export const incidentEvidenceInput = z.strictObject({
  kind: z.enum(INCIDENT_EVIDENCE_KINDS).exclude(['ALERT', 'DEPLOYMENT']),
  summary: z.string().trim().min(1).max(2000),
  serviceId: slug.nullable().default(null),
  observedAt: z.iso.datetime().optional(),
  stance: z
    .strictObject({ hypothesis: z.enum(HYPOTHESIS_TYPES), direction: z.enum(['SUPPORTS', 'CONTRADICTS']) })
    .optional(),
});

export const INCIDENT_INPUTS = {
  'incident.formOptions': z.strictObject({}),
  'incident.list': z.strictObject({
    status: z.enum(INCIDENT_STATES).optional(),
    openOnly: z.boolean().default(true),
    cursor: z.string().max(2000).optional(),
    limit: z.int().min(1).max(50).default(20),
  }),
  'incident.get': z.strictObject({ incidentId: id }),
  'incident.timeline': z.strictObject({ incidentId: id }),
  'incident.declare': z.strictObject({
    title: z.string().trim().min(5).max(200),
    description: z.string().max(4000).default(''),
    serviceIds: z.array(slug).min(1).max(10),
    severity: z.enum(SEVERITIES),
  }),
  'incident.triage': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    severity: z.enum(SEVERITIES),
    commanderAccountId: accountId,
  }),
  'incident.startInvestigation': z.strictObject({ incidentId: id, expectedVersion: version }),
  'incident.addEvidence': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    evidence: incidentEvidenceInput,
  }),
  'incident.decideCause': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    causeId: z.string().min(1).max(200),
    decision: z.enum(['CONFIRMED', 'REJECTED']),
    note: z.string().trim().min(5).max(1000),
  }),
  'incident.dismiss': z.strictObject({
    incidentId: id,
    expectedVersion: version,
    reason: z.string().trim().min(10).max(1000),
  }),
} as const;

export type IncidentEvidenceInput = z.infer<typeof incidentEvidenceInput>;
export type DeclareIncidentInput = z.infer<(typeof INCIDENT_INPUTS)['incident.declare']>;
