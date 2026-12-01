/**
 * IncidentMemory and Continuous Learning domain (docs/specifications/incident-memory.md).
 * - Postmortems are generated from recorded facts. Hypotheses stay separate from the confirmed root cause.
 * - Publishing feeds release-risk history, which closes the loop with ReleaseGuard.
 * - Release requirements become PolicyProposals. Only an admin can activate them (AI and the app never change policy).
 */
import { createHash } from 'node:crypto';
import type { GateConfig, OrganizationConfiguration } from '../../../platform/configuration/schema';
import { AppError } from '../../../shared/result';
import type { Incident } from '../../incident/domain/types';
import type { HistoricalIncident, PreventionActionSummary } from '../../risk/domain/risk-engine';

export const RECURRENCE_DAYS = 180;
export const SIMILARITY_THRESHOLD = 0.3;
export type RequirementEvidenceKind = 'LOAD_TEST' | 'QA_RESULT' | 'ROLLBACK_PLAN';

export interface PreventionAction {
  id: string;
  title: string;
  serviceId: string;
  releaseRequirement: { evidenceKind: RequirementEvidenceKind; tagsAny: string[] } | null;
  taskId: string | null;
  status: 'OPEN' | 'DONE';
}

export interface Postmortem {
  id: string;
  incidentId: string;
  title: string;
  severity: string;
  serviceIds: string[];
  status: 'DRAFT' | 'PUBLISHED';
  summary: string;
  impact: string;
  timeline: { at: string; action: string; actor: string; outcome: string }[];
  evidence: { id: string; kind: string; summary: string }[];
  hypotheses: { id: string; title: string; status: string; confidence: string }[];
  confirmedRootCause: string;
  contributingFactors: string[];
  tags: string[];
  mitigationSummary: string[];
  preventionActions: PreventionAction[];
  detectedAt: string;
  restoredAt: string | null;
  authors: string[];
  publishedAt: string | null;
  publishedBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface PolicyProposal {
  id: string;
  sourcePostmortemId: string;
  sourceIncidentId: string;
  preventionActionId: string;
  gate: GateConfig;
  rationale: string;
  status: 'PROPOSED' | 'ACTIVATED' | 'REJECTED';
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  activatedConfigVersion: number | null;
  version: number;
}

export function generateDraft(
  incident: Incident,
  ctx: {
    id: string;
    authorId: string;
    now: Date;
    timeline: Postmortem['timeline'];
    mitigations: { type: string; status: string; summary: string }[];
  },
): Postmortem {
  const at = ctx.now.toISOString();
  const confirmed = incident.suspectedCauses.find((c) => c.status === 'CONFIRMED');
  return {
    id: ctx.id,
    incidentId: incident.id,
    title: incident.title,
    severity: incident.severity,
    serviceIds: [...incident.serviceIds],
    status: 'DRAFT',
    summary: '',
    impact: '',
    timeline: ctx.timeline.slice(0, 100),
    evidence: incident.evidence.slice(0, 30).map((e) => ({ id: e.id, kind: e.kind, summary: e.summary })),
    hypotheses: incident.suspectedCauses.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
      confidence: c.confidence,
    })),
    // Only a human-confirmed cause pre-fills the root cause. Hypotheses are never promoted automatically.
    confirmedRootCause: confirmed?.title ?? '',
    contributingFactors: [],
    tags: [],
    mitigationSummary: ctx.mitigations.map((m) => `${m.type} (${m.status}): ${m.summary}`),
    preventionActions: [],
    detectedAt: incident.detectedAt,
    restoredAt: incident.recovery?.confirmedAt ?? null,
    authors: [ctx.authorId],
    publishedAt: null,
    publishedBy: null,
    createdAt: at,
    updatedAt: at,
    version: 0,
  };
}

export interface DraftPatch {
  summary?: string;
  impact?: string;
  confirmedRootCause?: string;
  contributingFactors?: string[];
  tags?: string[];
  preventionActions?: {
    id?: string;
    title: string;
    serviceId: string;
    releaseRequirement: PreventionAction['releaseRequirement'];
  }[];
}

export function updateDraft(
  pm: Postmortem,
  patch: DraftPatch,
  opts: {
    allowedTags: readonly string[];
    allowedServices: readonly string[];
    ids: () => string;
    now: Date;
    authorId?: string;
  },
): Postmortem {
  if (pm.status !== 'DRAFT')
    throw new AppError('INVALID_TRANSITION', 'A published postmortem cannot be edited.');
  const unknownTags = (patch.tags ?? []).filter((t) => !opts.allowedTags.includes(t));
  if (unknownTags.length > 0)
    throw new AppError('VALIDATION_ERROR', `Unknown tags: ${unknownTags.join(', ')}.`);
  const tagsForReq = (patch.preventionActions ?? []).flatMap((a) => a.releaseRequirement?.tagsAny ?? []);
  const unknownReqTags = tagsForReq.filter((t) => !opts.allowedTags.includes(t));
  if (unknownReqTags.length > 0)
    throw new AppError('VALIDATION_ERROR', `Unknown tags: ${unknownReqTags.join(', ')}.`);
  const badServices = (patch.preventionActions ?? []).filter(
    (a) => !opts.allowedServices.includes(a.serviceId),
  );
  if (badServices.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Unknown service in prevention action: ${badServices.map((a) => a.serviceId).join(', ')}.`,
    );
  }
  const existing = new Map(pm.preventionActions.map((a) => [a.id, a]));
  return {
    ...pm,
    ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
    ...(patch.impact !== undefined ? { impact: patch.impact } : {}),
    ...(patch.confirmedRootCause !== undefined ? { confirmedRootCause: patch.confirmedRootCause } : {}),
    ...(patch.contributingFactors !== undefined ? { contributingFactors: patch.contributingFactors } : {}),
    ...(patch.tags !== undefined ? { tags: [...new Set(patch.tags)] } : {}),
    ...(patch.preventionActions !== undefined
      ? {
          preventionActions: patch.preventionActions.map((a) => {
            const prev = a.id ? existing.get(a.id) : undefined;
            return {
              id: prev?.id ?? opts.ids(),
              title: a.title,
              serviceId: a.serviceId,
              releaseRequirement: a.releaseRequirement,
              taskId: prev?.taskId ?? null,
              status: prev?.status ?? 'OPEN',
            };
          }),
        }
      : {}),
    authors:
      opts.authorId && !pm.authors.includes(opts.authorId) ? [...pm.authors, opts.authorId] : pm.authors,
    updatedAt: opts.now.toISOString(),
  };
}

export function publish(pm: Postmortem, by: string, now: Date): Postmortem {
  if (pm.status !== 'DRAFT') throw new AppError('INVALID_TRANSITION', 'Already published.');
  const reasons: string[] = [];
  if (pm.confirmedRootCause.trim().length < 10)
    reasons.push('A confirmed root cause (at least 10 characters) is required.');
  if (pm.tags.length === 0) reasons.push('At least one tag is required (tags drive recurrence detection).');
  if (pm.preventionActions.length === 0) reasons.push('At least one prevention action is required.');
  if (reasons.length > 0)
    throw new AppError('PRECONDITION_FAILED', 'The postmortem is not ready to publish.', reasons);
  const at = now.toISOString();
  return { ...pm, status: 'PUBLISHED', publishedAt: at, publishedBy: by, updatedAt: at };
}

/** History records per service: what ReleaseGuard reads for recurrence (closing the loop). */
export function historyFor(pm: Postmortem): {
  serviceId: string;
  incident: HistoricalIncident;
  preventionActions: PreventionActionSummary[];
}[] {
  const incident: HistoricalIncident = {
    id: pm.incidentId,
    title: pm.title,
    serviceIds: pm.serviceIds,
    tags: pm.tags,
    occurredAt: pm.detectedAt,
    severity: pm.severity,
  };
  return pm.serviceIds.map((serviceId) => ({
    serviceId,
    incident,
    preventionActions: pm.preventionActions
      .filter((a) => a.serviceId === serviceId)
      .map((a) => ({ id: a.id, title: a.title, serviceId: a.serviceId, status: a.status })),
  }));
}

export function proposalsFrom(pm: Postmortem): PolicyProposal[] {
  return pm.preventionActions
    .filter((a) => a.releaseRequirement)
    .map((a) => {
      const req = a.releaseRequirement as NonNullable<PreventionAction['releaseRequirement']>;
      const short = createHash('sha256').update(`${pm.id}:${a.id}`).digest('hex').slice(0, 8);
      return {
        id: `pp-${short}`,
        sourcePostmortemId: pm.id,
        sourceIncidentId: pm.incidentId,
        preventionActionId: a.id,
        gate: {
          id: `learned-${short}`,
          name: `${req.evidenceKind.replace('_', ' ').toLowerCase()} required: ${a.serviceId}${req.tagsAny.length ? ` (${req.tagsAny.join(', ')})` : ''}`.slice(
            0,
            120,
          ),
          mandatory: true,
          when: { serviceIds: [a.serviceId], ...(req.tagsAny.length > 0 ? { tagsAny: req.tagsAny } : {}) },
          requiresAnyOf: [req.evidenceKind],
          explanation: `Learned from "${pm.title}" (${pm.incidentId}): ${a.title}`.slice(0, 400),
        },
        rationale: `Prevention action "${a.title}" from the published postmortem of ${pm.title}.`,
        status: 'PROPOSED',
        createdBy: 'system:learning',
        createdAt: pm.publishedAt ?? pm.updatedAt,
        decidedBy: null,
        decidedAt: null,
        activatedConfigVersion: null,
        version: 0,
      };
    });
}

/** Returns a new configuration with the proposal's gate (no-op if a gate with that id exists). */
export function applyProposalToConfig(
  config: OrganizationConfiguration,
  p: PolicyProposal,
): OrganizationConfiguration {
  if (config.riskConfig.gates.some((g) => g.id === p.gate.id)) return config;
  return { ...config, riskConfig: { ...config.riskConfig, gates: [...config.riskConfig.gates, p.gate] } };
}

const features = (x: { serviceIds: readonly string[]; tags: readonly string[] }) =>
  new Set([...x.serviceIds.map((s) => `svc:${s}`), ...x.tags.map((t) => `tag:${t}`)]);

export function similarity(
  a: { serviceIds: readonly string[]; tags: readonly string[] },
  b: { serviceIds: readonly string[]; tags: readonly string[] },
): number {
  const fa = features(a);
  const fb = features(b);
  const union = new Set([...fa, ...fb]);
  if (union.size === 0) return 0;
  const inter = [...fa].filter((f) => fb.has(f)).length;
  return inter / union.size;
}

export function findSimilar(
  target: { id: string; serviceIds: readonly string[]; tags: readonly string[] },
  candidates: readonly Postmortem[],
  limit = 5,
): { postmortemId: string; incidentId: string; title: string; score: number; publishedAt: string | null }[] {
  return candidates
    .filter((c) => c.id !== target.id && c.incidentId !== target.id && c.status === 'PUBLISHED')
    .map((c) => ({
      postmortemId: c.id,
      incidentId: c.incidentId,
      title: c.title,
      score: Math.round(similarity(target, c) * 100) / 100,
      publishedAt: c.publishedAt,
    }))
    .filter((r) => r.score >= SIMILARITY_THRESHOLD)
    .sort((a, b) => b.score - a.score || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
    .slice(0, limit);
}

export function recurringPatterns(
  postmortems: readonly Postmortem[],
  now: Date,
): { serviceId: string; tag: string; count: number; postmortemIds: string[] }[] {
  const cutoff = now.getTime() - RECURRENCE_DAYS * 86_400_000;
  const groups = new Map<string, string[]>();
  for (const pm of postmortems) {
    if (!pm.publishedAt || Date.parse(pm.publishedAt) < cutoff) continue;
    for (const s of pm.serviceIds)
      for (const t of pm.tags) groups.set(`${s}|${t}`, [...(groups.get(`${s}|${t}`) ?? []), pm.id]);
  }
  return [...groups.entries()]
    .filter(([, ids]) => ids.length >= 2)
    .map(([k, ids]) => {
      const [serviceId, tag] = k.split('|') as [string, string];
      return { serviceId, tag, count: ids.length, postmortemIds: ids.sort() };
    })
    .sort((a, b) => b.count - a.count || a.serviceId.localeCompare(b.serviceId));
}
