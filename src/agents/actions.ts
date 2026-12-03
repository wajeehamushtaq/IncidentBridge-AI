/**
 * Rovo "Reliability Commander" actions (docs/specifications/rovo-agent.md, ADR-0007).
 * All actions are GET: they read through the same application services and permission checks as the UI.
 * The caller is ALWAYS identified from the Forge invocation context, never from action inputs.
 */
import { z } from 'zod';
import type { IncidentService } from '../modules/incident/application/incident-service';
import type { LearningService } from '../modules/learning/application/learning-service';
import type { MitigationService } from '../modules/mitigation/application/mitigation-service';
import type { OrchestrationService } from '../modules/orchestration/application/orchestration-service';
import type { ReleaseService } from '../modules/release/application/release-service';
import { resolveActor } from '../platform/authorization/resolve-actor';
import type { ActorContext } from '../platform/authorization/roles';
import type { ActiveConfiguration } from '../platform/configuration/configuration-service';
import type { PlatformIdentity } from '../shared/ports';
import { AppError } from '../shared/result';
import {
  agentError,
  incidentBrief,
  rankedEvidenceBrief,
  releaseRiskBrief,
  untrusted,
  wrapForAgent,
} from './views';

export interface AgentServices {
  incidents: Pick<IncidentService, 'get' | 'list' | 'timeline'>;
  orchestration: Pick<OrchestrationService, 'listForIncident'>;
  mitigations: Pick<MitigationService, 'listForIncident'>;
  learning: Pick<LearningService, 'get' | 'outstandingPrevention'>;
  releases: Pick<ReleaseService, 'get' | 'list'>;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  identity: PlatformIdentity;
}

const idInput = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/, 'Use the id shown in IncidentBridge.');
/** Agents often send '' for omitted optional inputs: treat it as absent. */
const blankAsUndefined = (v: unknown) => (v === '' || v === null ? undefined : v);

interface ActionDef<I extends z.ZodType> {
  name: string;
  description: string;
  inputs: Record<string, { title: string; description: string; required: boolean }>;
  schema: I;
  run: (actor: ActorContext, input: z.infer<I>, svc: AgentServices) => Promise<unknown>;
}
const define = <I extends z.ZodType>(d: ActionDef<I>) => d;

export const AGENT_ACTIONS = {
  'get-incident-context': define({
    name: 'Get incident context',
    description:
      'Get facts, hypotheses (not confirmed causes), classification and recovery status of an IncidentBridge incident. Without incidentId, lists open incidents.',
    inputs: {
      incidentId: {
        title: 'Incident ID',
        description: 'IncidentBridge incident id. Leave empty to list open incidents.',
        required: false,
      },
    },
    schema: z.object({ incidentId: z.preprocess(blankAsUndefined, idInput.optional()) }),
    run: async (actor, input, svc) => {
      if (!input.incidentId) {
        const list = await svc.incidents.list(actor, { openOnly: true, limit: 10 });
        return {
          openIncidents: list.items.map((i) => ({
            incidentId: i.id,
            title: untrusted(i.title, 200),
            severity: i.severity,
            status: i.status,
            classification: i.classification,
            services: i.serviceIds,
          })),
        };
      }
      return incidentBrief((await svc.incidents.get(actor, input.incidentId)).incident);
    },
  }),

  'get-ranked-evidence': define({
    name: 'Get ranked evidence',
    description:
      'Get the ranked evidence of an incident with evidence ids, sources and timestamps. Use the ids to cite facts.',
    inputs: {
      incidentId: { title: 'Incident ID', description: 'IncidentBridge incident id', required: true },
    },
    schema: z.object({ incidentId: idInput }),
    run: async (actor, input, svc) => {
      const v = await svc.incidents.get(actor, input.incidentId);
      return {
        incidentId: input.incidentId,
        evidence: rankedEvidenceBrief(v.rankedEvidence),
        relatedDeployments: v.relatedDeployments.map((d) => ({
          deploymentId: d.deploymentId,
          service: d.serviceId,
          version: d.version,
          phase: d.phase,
          completedAt: d.completedAt,
          releaseWasApproved: !d.unapproved,
          source: 'SIMULATOR (simulated)',
        })),
      };
    },
  }),

  'find-similar-incidents': define({
    name: 'Find similar incidents',
    description:
      'Find similar past incidents (published postmortems) and recurring service/tag patterns for an incident.',
    inputs: {
      incidentId: { title: 'Incident ID', description: 'IncidentBridge incident id', required: true },
    },
    schema: z.object({ incidentId: idInput }),
    run: async (actor, input, svc) => {
      const v = await svc.learning.get(actor, input.incidentId);
      return {
        similar: v.similar.map((s) => ({
          incidentId: s.incidentId,
          title: untrusted(s.title, 200),
          similarity: s.score,
          publishedAt: s.publishedAt,
        })),
        recurringPatterns: v.recurring,
        postmortemStatus: v.postmortem?.status ?? 'NONE',
      };
    },
  }),

  'get-team-blockers': define({
    name: 'Get team tasks and blockers',
    description:
      'Get the Jira response tasks of an incident by team, their status, acknowledgement and cross-team blockers.',
    inputs: {
      incidentId: { title: 'Incident ID', description: 'IncidentBridge incident id', required: true },
    },
    schema: z.object({ incidentId: idInput }),
    run: async (actor, input, svc) => {
      const { tasks, blockers } = await svc.orchestration.listForIncident(actor, input.incidentId);
      return {
        tasks: tasks.map((t) => ({
          team: t.teamId,
          title: untrusted(t.title, 200),
          jiraIssueKey: t.jiraIssueKey,
          status: t.status,
          acknowledged: t.acknowledgedAt !== null,
          kind: t.origin.kind,
        })),
        blockers: blockers.map((b) => ({
          team: b.teamId,
          waitingOn: b.blockedBy.map((x) => ({
            team: x.teamId,
            jiraIssueKey: x.jiraIssueKey,
            crossTeam: x.crossTeam,
          })),
        })),
      };
    },
  }),

  'get-mitigation-and-recovery': define({
    name: 'Get mitigation and recovery status',
    description:
      'Get mitigation proposals (approvals still required, expiry, execution) and recovery verification readiness of an incident. Read-only.',
    inputs: {
      incidentId: { title: 'Incident ID', description: 'IncidentBridge incident id', required: true },
    },
    schema: z.object({ incidentId: idInput }),
    run: async (actor, input, svc) => {
      const [mitigations, incident] = await Promise.all([
        svc.mitigations.listForIncident(actor, input.incidentId),
        svc.incidents.get(actor, input.incidentId),
      ]);
      return {
        mitigations: mitigations.map(({ proposal: p, remainingRoles }) => ({
          mitigationId: p.id,
          type: p.type,
          status: p.status,
          risk: p.risk.level,
          riskWarnings: p.risk.warnings,
          description: untrusted(p.description, 300),
          approvalsStillRequired: remainingRoles,
          expiresAt: p.expiresAt,
          executionOutcome: p.execution?.outcome ?? null,
        })),
        recovery: incidentBrief(incident.incident).recovery,
        note: 'Approvals and restoration can only be performed by authorized people in IncidentBridge.',
      };
    },
  }),

  'get-incident-timeline': define({
    name: 'Get incident timeline',
    description:
      'Get the audited timeline of an incident: who did what, when, and whether it succeeded or was denied.',
    inputs: {
      incidentId: { title: 'Incident ID', description: 'IncidentBridge incident id', required: true },
    },
    schema: z.object({ incidentId: idInput }),
    run: async (actor, input, svc) => {
      const records = await svc.incidents.timeline(actor, input.incidentId);
      return {
        timeline: records.slice(0, 40).map((a) => ({
          at: a.at,
          action: a.action,
          actorType: a.actor.type,
          outcome: a.outcome,
          reasons: a.reasons.map((r) => untrusted(r, 200)),
        })),
      };
    },
  }),

  'get-release-risk': define({
    name: 'Get release risk',
    description:
      'Get the risk assessment of a release: score, unmet mandatory gates, unknown factors, missing evidence, related past incidents. Without releaseId, lists recent releases.',
    inputs: {
      releaseId: {
        title: 'Release ID',
        description: 'IncidentBridge release id. Leave empty to list recent releases.',
        required: false,
      },
    },
    schema: z.object({ releaseId: z.preprocess(blankAsUndefined, idInput.optional()) }),
    run: async (actor, input, svc) => {
      if (!input.releaseId) {
        const list = await svc.releases.list(actor, { limit: 10 });
        return {
          releases: list.items.map((r) => ({
            releaseId: r.id,
            name: untrusted(r.name, 150),
            status: r.status,
            band: r.band,
            decision: r.decision,
          })),
        };
      }
      return releaseRiskBrief(await svc.releases.get(actor, input.releaseId));
    },
  }),

  'get-outstanding-prevention': define({
    name: 'Get outstanding prevention actions',
    description:
      'List open prevention actions from published postmortems (optionally for one service) that still raise release risk.',
    inputs: {
      serviceId: {
        title: 'Service ID',
        description: 'Service id from the registry, e.g. booking-api. Leave empty for all.',
        required: false,
      },
    },
    schema: z.object({
      serviceId: z.preprocess(
        blankAsUndefined,
        z
          .string()
          .regex(/^[a-z0-9][a-z0-9-]{0,40}$/)
          .optional(),
      ),
    }),
    run: async (actor, input, svc) => ({
      outstanding: await svc.learning.outstandingPrevention(actor, input.serviceId),
    }),
  }),
} as const;

export type AgentActionKey = keyof typeof AGENT_ACTIONS;

/**
 * Executes one action for the authenticated user.
 * Inputs are validated. Undeclared inputs are ignored (agents may add fields) and are never used for identity.
 */
export async function runAgentAction(
  key: AgentActionKey,
  rawInputs: unknown,
  accountId: string | undefined,
  svc: AgentServices,
) {
  try {
    const def = AGENT_ACTIONS[key] as ActionDef<z.ZodType>;
    const parsed = def.schema.safeParse(rawInputs ?? {});
    if (!parsed.success) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Invalid action input.',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      );
    }
    const actor = await resolveActor(accountId, svc.config, svc.identity);
    return wrapForAgent(await def.run(actor, parsed.data, svc));
  } catch (err) {
    return agentError(err);
  }
}
