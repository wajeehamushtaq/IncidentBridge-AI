/**
 * Deterministic advisory views for the Reliability Commander (docs/specifications/rovo-agent.md, section "Upgrade").
 * Pure functions: they derive structure from application data and never call a model. The agent writes the prose;
 * these views decide what counts as a fact, a hypothesis or an unknown, and who is authorized to act.
 * Nothing here approves, changes or executes anything: every step that changes state names the people and the
 * permission it needs, taken from the live permission table and the active policy.
 */
import type { IncidentView } from '../modules/incident/application/incident-service';
import type { IncidentEvidence, SuspectedCause } from '../modules/incident/domain/types';
import type { PostmortemView } from '../modules/learning/application/learning-service';
import type { ReleaseView } from '../modules/release/application/release-service';
import type { RecoveryMonitor } from '../modules/recovery/domain/monitoring';
import { PERMISSIONS } from '../platform/authorization/permissions';
import type { Role } from '../platform/authorization/roles';
import type { OrganizationConfiguration } from '../platform/configuration/schema';
import { untrusted } from './views';

type Permission = keyof typeof PERMISSIONS;
const MAX_PEOPLE = 5;

/** Roles allowed by the permission table, plus the predicates that further restrict them. */
export function authorityFor(permission: Permission) {
  const rule = PERMISSIONS[permission] as { roles: readonly Role[] | string; predicates?: readonly string[] };
  return {
    permission,
    roles: typeof rule.roles === 'string' ? ['ANY_AUTHENTICATED'] : [...rule.roles],
    conditions: (rule.predicates ?? []).map((p) =>
      p === 'notCreator'
        ? 'The person who created the request cannot approve it (separation of duties).'
        : p === 'isServiceOwner'
          ? 'Only a registered owner of the service.'
          : p,
    ),
  };
}

/** Account ids that hold a role in the active configuration (capped; Rovo can render them as mentions). */
export function holdersOf(config: OrganizationConfiguration, role: Role, exclude: readonly string[] = []) {
  return config.roleAssignments
    .filter((a) => a.roles.includes(role) && !exclude.includes(a.accountId))
    .map((a) => a.accountId)
    .slice(0, MAX_PEOPLE);
}

const evidenceBrief = (e: IncidentEvidence) => ({
  evidenceId: e.id,
  kind: e.kind,
  source: e.source === 'SIMULATOR' ? 'SIMULATOR (simulated)' : e.source,
  serviceId: e.serviceId,
  observedAt: e.observedAt,
  summary: untrusted(e.summary, 300),
});

const causeStatus = (c: SuspectedCause) =>
  c.status === 'HYPOTHESIS'
    ? 'HYPOTHESIS (not confirmed)'
    : c.status === 'CONFIRMED'
      ? 'CONFIRMED by a person'
      : 'REJECTED by a person';

// ---------------------------------------------------------------------------------------------- root cause

export function rootCauseExplanation(view: Pick<IncidentView, 'incident' | 'relatedDeployments'>) {
  const i = view.incident;
  const byId = new Map(i.evidence.map((e) => [e.id, e]));
  const kinds = new Set(i.evidence.map((e) => e.kind));
  const resolve = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const e = byId.get(id);
      return e ? [evidenceBrief(e)] : [];
    });

  const hypotheses = i.suspectedCauses
    .filter((c) => c.status !== 'REJECTED')
    .map((c) => {
      const unknowns: string[] = [];
      const steps: string[] = [];
      if (c.supportingEvidence.length === 0) unknowns.push('No evidence supports this hypothesis yet.');
      if (c.type === 'DEPLOYMENT') {
        const dep = view.relatedDeployments.find((d) => `deployment:${d.deploymentId}` === c.id);
        if (!dep) unknowns.push('The deployment record for this hypothesis was not found.');
        if (dep && !dep.changes) {
          unknowns.push('The contents of the deployment (pull requests, commits, migrations) are unknown.');
        }
        if (!kinds.has('LOG_EXCERPT')) unknowns.push('No log excerpt links the errors to this change.');
        steps.push(
          'Compare the error onset with the deployment completion time and the services it touched.',
          'Review the change list of the deployment for risky changes (connection pools, timeouts, schema).',
        );
        if (dep?.changes?.migrations?.length) {
          steps.push(
            'Check the status of the database migration in this deployment. Do not run destructive or schema-reverting operations without an approved mitigation.',
          );
        }
        steps.push(
          'If the evidence holds, propose a rollback in IncidentBridge. It runs only after the policy approvers approve it.',
        );
      } else if (c.type === 'INFRASTRUCTURE') {
        if (!kinds.has('INFRA_EVENT')) unknowns.push('No infrastructure event has been recorded.');
        steps.push(
          'Check infrastructure dashboards and dependencies of the affected services for saturation or failover.',
        );
      } else {
        if (!kinds.has('VENDOR_STATUS'))
          unknowns.push('No vendor status evidence has been recorded for the dependency.');
        steps.push(
          'Check the vendor status page and record it as VENDOR_STATUS evidence.',
          'Consider a fallback or feature flag for the dependency (a mitigation that needs approval).',
        );
      }
      if (c.contradictingEvidence.length > 0) {
        steps.unshift('Resolve the contradicting evidence first: it weakens this hypothesis.');
      }
      return {
        hypothesisId: c.id,
        type: c.type,
        status: causeStatus(c),
        confidence: c.confidence,
        statement: untrusted(c.title, 250),
        supportingEvidence: resolve(c.supportingEvidence),
        contradictingEvidence: resolve(c.contradictingEvidence),
        unknowns,
        nextDiagnosticSteps: steps,
        decisionNote: c.decisionNote ? untrusted(c.decisionNote, 300) : null,
      };
    });

  const unknowns: string[] = [];
  if (!kinds.has('METRIC')) unknowns.push('No metric evidence has been recorded.');
  if (i.suspectedCauses.length === 0) {
    unknowns.push(
      'No hypothesis has been generated: no correlated deployment, infrastructure or vendor signal.',
    );
  }
  return {
    incidentId: i.id,
    incidentStatus: i.status,
    facts: {
      alerts: i.alerts.slice(0, 10).map((a) => ({
        alertId: a.alertId,
        signal: a.signal,
        serviceId: a.serviceId,
        value: a.value,
        threshold: a.threshold,
        receivedAt: a.receivedAt,
      })),
      evidenceCount: i.evidence.length,
      detectedAt: i.detectedAt,
    },
    confirmedCause: i.suspectedCauses.find((c) => c.status === 'CONFIRMED')?.id ?? null,
    hypotheses,
    rejectedHypotheses: i.suspectedCauses.filter((c) => c.status === 'REJECTED').map((c) => c.id),
    unknowns,
    whoCanConfirmACause: authorityFor('incident.confirmCause'),
    rule: 'Correlation is not causation. A cause is CONFIRMED only when an authorized person confirms it in IncidentBridge.',
  };
}

// ---------------------------------------------------------------------------------------------- response plan

export interface PlanInputs {
  view: Pick<IncidentView, 'incident'>;
  config: OrganizationConfiguration;
  tasks: {
    teamId: string;
    title: string;
    status: string;
    jiraIssueKey: string | null;
    acknowledged: boolean;
  }[];
  blockers: { teamId: string; waitingOn: string[] }[];
  mitigations: { mitigationId: string; type: string; status: string; approvalsStillRequired: string[] }[];
  downstream: string[];
}

interface PlanStep {
  step: string;
  why: string;
  /** True when the step changes state: IncidentBridge enforces the permission and records an audit entry. */
  requiresAuthorization: boolean;
  permission?: ReturnType<typeof authorityFor>;
}

const PLAN_ROLES = [
  { key: 'INCIDENT_COMMANDER', label: 'Incident Commander', role: 'INCIDENT_COMMANDER' },
  { key: 'BACKEND', label: 'Backend engineers', role: 'DEVELOPER' },
  { key: 'DEVOPS', label: 'DevOps', role: 'DEVOPS' },
  { key: 'QA', label: 'QA', role: 'QA' },
  { key: 'RELEASE_MANAGER', label: 'Release Manager', role: 'RELEASE_MANAGER' },
  { key: 'CUSTOMER_SUPPORT', label: 'Customer Support', role: 'CRM' },
] as const satisfies readonly { key: string; label: string; role: Role }[];

export function responsePlan(p: PlanInputs) {
  const i = p.view.incident;
  const s = i.status;
  const open = !['RESTORED', 'CLOSED'].includes(s);
  const steps: Record<(typeof PLAN_ROLES)[number]['key'], PlanStep[]> = {
    INCIDENT_COMMANDER: [],
    BACKEND: [],
    DEVOPS: [],
    QA: [],
    RELEASE_MANAGER: [],
    CUSTOMER_SUPPORT: [],
  };
  const lead = i.suspectedCauses.filter((c) => c.status !== 'REJECTED').sort((a, b) => b.score - a.score)[0];
  const pending = p.mitigations.filter((m) =>
    ['PROPOSED', 'AWAITING_APPROVAL', 'APPROVED', 'EXECUTING'].includes(m.status),
  );
  const awaitingApproval = pending.filter((m) => ['PROPOSED', 'AWAITING_APPROVAL'].includes(m.status));
  const checks = i.recovery?.checks ?? [];
  const missing = (id: string) =>
    checks.some((c) => c.id.startsWith(id) && (c.status === 'MISSING' || c.status === 'FAILED'));

  // Incident Commander
  if (s === 'DETECTED') {
    steps.INCIDENT_COMMANDER.push({
      step: 'Triage the incident: confirm severity and assign an incident commander.',
      why: 'Triage starts the coordinated response and the Jira response tasks.',
      requiresAuthorization: true,
      permission: authorityFor('incident.triage'),
    });
  }
  if (s === 'TRIAGED') {
    steps.INCIDENT_COMMANDER.push({
      step: 'Start the investigation.',
      why: 'Hypotheses can be confirmed or rejected only during investigation.',
      requiresAuthorization: true,
      permission: authorityFor('incident.startInvestigation'),
    });
  }
  const unacked = p.tasks.filter((t) => !t.acknowledged && t.status !== 'DONE');
  if (open && unacked.length) {
    steps.INCIDENT_COMMANDER.push({
      step: `Chase acknowledgement of ${unacked.length} response task(s): ${unacked
        .map((t) => t.jiraIssueKey ?? t.teamId)
        .slice(0, 5)
        .join(', ')}.`,
      why: 'Unacknowledged tasks are the usual cause of slow cross-team response.',
      requiresAuthorization: false,
    });
  }
  if (p.blockers.length) {
    steps.INCIDENT_COMMANDER.push({
      step: `Unblock teams: ${p.blockers.map((b) => `${b.teamId} waits on ${b.waitingOn.join(', ')}`).join('; ')}.`,
      why: 'Cross-team dependencies are blocking progress.',
      requiresAuthorization: false,
    });
  }
  if (s === 'VERIFYING') {
    steps.INCIDENT_COMMANDER.push({
      step: 'Confirm restoration once every recovery check has passed.',
      why: 'Restoration is a human decision; the recovery engine only supplies evidence.',
      requiresAuthorization: true,
      permission: authorityFor('recovery.confirmRestoration'),
    });
  }
  if (s === 'RESTORED') {
    steps.INCIDENT_COMMANDER.push({
      step: 'Generate the postmortem draft and close the incident after review.',
      why: 'Postmortem prevention actions feed future release gates.',
      requiresAuthorization: true,
      permission: authorityFor('incident.close'),
    });
  }

  // Backend
  if (open && lead) {
    steps.BACKEND.push({
      step: `Investigate hypothesis ${lead.id} (${lead.confidence}, not confirmed) and record supporting or contradicting evidence.`,
      why: 'Evidence decides between hypotheses; correlation alone is not a cause.',
      requiresAuthorization: true,
      permission: authorityFor('incident.addEvidence'),
    });
    if (lead.status === 'HYPOTHESIS' && ['INVESTIGATING', 'MITIGATING'].includes(s)) {
      steps.BACKEND.push({
        step: 'Confirm or reject the hypothesis when the evidence is conclusive.',
        why: 'Only a human can mark a cause CONFIRMED.',
        requiresAuthorization: true,
        permission: authorityFor('incident.confirmCause'),
      });
    }
  } else if (open) {
    steps.BACKEND.push({
      step: 'Collect logs and metrics for the observed services: no hypothesis exists yet.',
      why: 'Without evidence the cause is UNKNOWN.',
      requiresAuthorization: false,
    });
  }

  // DevOps
  if (open && lead?.type === 'DEPLOYMENT' && pending.length === 0 && ['INVESTIGATING'].includes(s)) {
    steps.DEVOPS.push({
      step: `Prepare a rollback proposal for ${lead.ref ?? lead.id}.`,
      why: 'A rollback is the fastest reversible mitigation for a deployment regression. It needs approval first.',
      requiresAuthorization: true,
      permission: authorityFor('mitigation.propose'),
    });
  }
  if (lead?.type === 'INFRASTRUCTURE' && open) {
    steps.DEVOPS.push({
      step: 'Check infrastructure health for the observed services and their dependencies.',
      why: 'An infrastructure hypothesis is open.',
      requiresAuthorization: false,
    });
  }
  const approved = pending.filter((m) => m.status === 'APPROVED');
  if (approved.length) {
    steps.DEVOPS.push({
      step: `Execute approved mitigation(s): ${approved.map((m) => m.mitigationId).join(', ')} and record the result.`,
      why: 'Approval has been granted by the required roles.',
      requiresAuthorization: true,
      permission: authorityFor('mitigation.startExecution'),
    });
  }
  if (s === 'VERIFYING' && i.recovery?.monitor) {
    steps.DEVOPS.push({
      step: 'Watch the recovery monitor and collect telemetry until the healthy window completes.',
      why: 'The recovery policy decides RECOVERED, REGRESSED or RECOVERY FAILED from metrics.',
      requiresAuthorization: true,
      permission: authorityFor('recovery.collectTelemetry'),
    });
  }

  // QA
  if (s === 'VERIFYING' && missing('QA_REGRESSION_PASSED')) {
    steps.QA.push({
      step: 'Run the regression suite on the affected services and submit the result as recovery evidence.',
      why: 'The recovery policy for this severity requires a passing regression run.',
      requiresAuthorization: true,
      permission: authorityFor('recovery.submitEvidence'),
    });
  } else if (open) {
    steps.QA.push({
      step: 'Prepare the regression suite for the affected services so it can run as soon as mitigation completes.',
      why: 'Recovery verification may require it.',
      requiresAuthorization: false,
    });
  }

  // Release Manager
  if (awaitingApproval.length) {
    steps.RELEASE_MANAGER.push({
      step: `Review mitigation(s) awaiting approval: ${awaitingApproval
        .map((m) => `${m.mitigationId} needs ${m.approvalsStillRequired.join(', ') || 'no further roles'}`)
        .join('; ')}.`,
      why: 'Mitigations run only after the policy approvers approve them.',
      requiresAuthorization: true,
      permission: authorityFor('mitigation.approve'),
    });
  }
  if (open) {
    steps.RELEASE_MANAGER.push({
      step: `Hold further releases to ${i.serviceIds.join(', ')} until the incident is restored.`,
      why: 'New changes make the cause harder to isolate.',
      requiresAuthorization: false,
    });
  }

  // Customer Support
  const customerFacing = i.businessImpact.customerFacing;
  if (open) {
    steps.CUSTOMER_SUPPORT.push({
      step:
        customerFacing === false
          ? 'No customer-facing impact is recorded. Stay ready in case the impact assessment changes.'
          : 'Prepare a customer status update using only confirmed facts. Do not promise a time to resolution or name an unconfirmed cause.',
      why:
        customerFacing === null
          ? 'Customer-facing impact is UNKNOWN.'
          : `Customer-facing impact: ${customerFacing ? 'yes' : 'no'}. Downstream services: ${p.downstream.join(', ') || 'none'}.`,
      requiresAuthorization: false,
    });
  }

  return {
    incidentId: i.id,
    status: s,
    severity: i.severity,
    roles: PLAN_ROLES.map((r) => ({
      role: r.label,
      incidentBridgeRole: r.role,
      people: holdersOf(p.config, r.role),
      steps: steps[r.key],
    })),
    existingJiraTasks: p.tasks.slice(0, 20).map((t) => ({
      team: t.teamId,
      jiraIssueKey: t.jiraIssueKey,
      status: t.status,
      acknowledged: t.acknowledged,
      title: untrusted(t.title, 200),
    })),
    note: 'This is a recommendation. Every step that changes state is performed by an authorized person in IncidentBridge, which checks the permission and records an audit entry.',
  };
}

// ---------------------------------------------------------------------------------------------- release gate

export function releaseGateExplanation(
  view: Pick<ReleaseView, 'release' | 'requiredApprovalRoles' | 'remainingApprovalRoles' | 'assessmentStale'>,
  config: OrganizationConfiguration,
  configVersion: number,
) {
  const r = view.release;
  const a = r.assessment;
  const gates = (a?.gateResults ?? []).map((g) => ({
    gateId: g.gateId,
    name: g.name,
    mandatory: g.mandatory,
    status: g.status,
    reason: untrusted(g.reason, 300),
    acceptedEvidence: g.requiresAnyOf,
    evidenceIds: g.evidenceRefs,
  }));
  const blocking = gates.filter((g) => g.mandatory && g.status !== 'PASS' && g.status !== 'NOT_APPLICABLE');
  const decision = a?.decision ?? 'NOT_ASSESSED';
  return {
    releaseId: r.id,
    name: untrusted(r.name, 150),
    status: r.status,
    decision,
    score: a?.score ?? null,
    band: a?.band ?? null,
    policy: {
      assessedWithConfigVersion: a?.configVersion ?? null,
      activeConfigVersion: configVersion,
      assessmentStale: view.assessmentStale,
    },
    gates,
    blockingGates: blocking.map((g) => g.gateId),
    whyBlocked:
      decision === 'BLOCKED'
        ? (a?.blockingReasons ?? []).map((b) => untrusted(b, 300))
        : decision === 'NOT_ASSESSED'
          ? ['The release has not been submitted for assessment yet.']
          : [],
    missingEvidence: (a?.missingEvidence ?? []).map((m) => ({
      ref: m.ref,
      howToResolve: untrusted(m.resolution, 300),
    })),
    unknownFactors: (a?.factors ?? []).filter((f) => f.status === 'UNKNOWN').map((f) => f.key),
    approval: {
      requiredRoles: view.requiredApprovalRoles,
      stillRequired: view.remainingApprovalRoles,
      recorded: r.approvals.map((x) => ({ satisfiedRoles: x.satisfiedRoles, at: x.at })),
      authorizedApprovers: view.remainingApprovalRoles.map((role) => ({
        role,
        people: holdersOf(config, role, [r.createdBy]),
      })),
      permission: authorityFor('release.approve'),
      rolesWithoutEligibleApprover: view.remainingApprovalRoles.filter(
        (role) => holdersOf(config, role, [r.createdBy]).length === 0,
      ),
      rules: [
        'A failed or UNKNOWN mandatory gate blocks the release whatever the numeric score.',
        'Blocked releases cannot be approved.',
        'Each required role must be satisfied by a different person.',
        'The release creator cannot approve their own release.',
      ],
    },
    note: 'IncidentBridge enforces these rules on the server. The assistant cannot approve, override or change a gate.',
  };
}

// ---------------------------------------------------------------------------------------------- postmortem

export function postmortemSummary(incidentId: string, v: Pick<PostmortemView, 'postmortem' | 'similar'>) {
  const pm = v.postmortem;
  if (!pm) {
    return {
      incidentId,
      status: 'NONE',
      note: 'No postmortem exists yet. An incident commander or engineering manager can generate a draft once the incident is restored.',
      similarIncidents: v.similar.map((s) => ({ incidentId: s.incidentId, similarity: s.score })),
    };
  }
  const minutes =
    pm.restoredAt !== null
      ? Math.round((Date.parse(pm.restoredAt) - Date.parse(pm.detectedAt)) / 60_000)
      : null;
  const open = pm.preventionActions.filter((p) => p.status === 'OPEN');
  return {
    incidentId,
    postmortemId: pm.id,
    status: pm.status === 'DRAFT' ? 'DRAFT (not yet reviewed or published)' : 'PUBLISHED',
    title: untrusted(pm.title, 200),
    severity: pm.severity,
    services: pm.serviceIds,
    detectedAt: pm.detectedAt,
    restoredAt: pm.restoredAt,
    timeToRestoreMinutes: minutes,
    summary: untrusted(pm.summary, 1200),
    impact: untrusted(pm.impact, 600),
    confirmedRootCause: pm.confirmedRootCause.trim()
      ? untrusted(pm.confirmedRootCause, 600)
      : 'UNKNOWN: no root cause was confirmed by a person.',
    hypotheses: pm.hypotheses.map((h) => ({
      id: h.id,
      status: h.status === 'HYPOTHESIS' ? 'HYPOTHESIS (not confirmed)' : h.status,
      confidence: h.confidence,
      title: untrusted(h.title, 200),
    })),
    contributingFactors: pm.contributingFactors.map((f) => untrusted(f, 300)),
    mitigations: pm.mitigationSummary.map((m) => untrusted(m, 300)),
    keyTimeline: pm.timeline.slice(0, 15).map((t) => ({
      at: t.at,
      action: t.action,
      outcome: t.outcome,
    })),
    evidenceIds: pm.evidence.map((e) => e.id).slice(0, 30),
    preventionActions: pm.preventionActions.map((p) => ({
      id: p.id,
      serviceId: p.serviceId,
      status: p.status,
      title: untrusted(p.title, 200),
      gatesFutureReleases: p.releaseRequirement !== null,
    })),
    openPreventionCount: open.length,
    similarIncidents: v.similar.map((s) => ({ incidentId: s.incidentId, similarity: s.score })),
  };
}

// ---------------------------------------------------------------------------------------------- recovery

export function recoveryMonitorBrief(m: RecoveryMonitor | null | undefined) {
  if (!m) return null;
  return {
    status: m.status,
    evaluatedAt: m.evaluatedAt,
    unmonitoredServices: m.unmonitoredServiceIds,
    services: m.services.map((s) => ({
      serviceId: s.serviceId,
      policyId: s.policy.id,
      status: s.status,
      healthyStreak: s.streak.count,
      requiredHealthySamples: s.policy.minConsecutiveHealthy,
      healthyMinutes: s.streak.spanMinutes,
      requiredHealthyMinutes: s.policy.healthyWindowMinutes,
      samples: s.samples.length,
      latestSampleSource:
        s.samples.at(-1)?.sourceKind === 'SIMULATED' ? 'SIMULATED' : s.samples.at(-1)?.sourceKind,
      reasons: s.reasons.slice(0, 5).map((r) => untrusted(r, 200)),
    })),
    rule: 'The recovery engine supplies evidence. Only the incident commander can confirm restoration.',
  };
}
