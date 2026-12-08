/**
 * Reliability Impact Dashboard metrics (docs/specifications/reliability-dashboard.md). Pure and deterministic.
 * Rules:
 * - Every metric is computed from recorded data only. There are no baselines, targets or "improvement" claims.
 * - A metric without data is UNKNOWN (value null, n = 0), never zero.
 * - Each metric carries its definition and sample size so the number can be checked.
 * - Simulated data is counted and labelled, and can be filtered out.
 */
import type { OrganizationConfiguration, Severity } from '../../../platform/configuration/schema';
import type { DeploymentRecord, Incident } from '../../incident/domain/types';
import type { ResponseTask } from '../../orchestration/domain/tasks';

type Service = OrganizationConfiguration['services'][number];
import type { Release } from '../../release/domain/types';

export const ORIGINS = ['ALL', 'SIMULATED', 'NOT_SIMULATED'] as const;
export type Origin = (typeof ORIGINS)[number];

export interface DashboardFilters {
  /** Inclusive start / exclusive end (ISO date-times). Incidents filter on detectedAt, releases on createdAt, deployments on completion. */
  from: string;
  to: string;
  severities: Severity[];
  serviceId: string | null;
  /** Incidents on services owned by this team; tasks assigned to it; releases touching its services. */
  teamId: string | null;
  /** Deployments and deployment-based metrics only: incidents carry no environment. */
  environment: 'production' | 'staging' | 'development' | null;
  origin: Origin;
}

export interface Metric {
  value: number | null;
  unit: 'minutes' | 'percent' | 'count';
  n: number;
  definition: string;
}

const metric = (value: number | null, unit: Metric['unit'], n: number, definition: string): Metric => ({
  value: value === null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10,
  unit,
  n,
  definition,
});
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (num: number, den: number) => (den > 0 ? (num / den) * 100 : null);

/** Simulated = created from the monitoring simulator (alert source) or by an in-app demo run. */
export const isSimulated = (i: Incident) =>
  i.source === 'ALERT' || i.evidence.some((e) => e.source === 'SIMULATOR') || !!i.demoArchived;

export interface ReportInput {
  incidents: Incident[];
  releases: Release[];
  deployments: DeploymentRecord[];
  tasks: ResponseTask[];
  services: Service[];
  truncated: boolean;
}

export function computeReport(input: ReportInput, f: DashboardFilters) {
  const from = ms(f.from);
  const to = ms(f.to);
  const inWindow = (iso: string | null | undefined) => {
    const t = ms(iso);
    return Number.isFinite(t) && t >= from && t < to;
  };
  const teamServices = f.teamId
    ? new Set(input.services.filter((s) => s.ownerTeamId === f.teamId).map((s) => s.id))
    : null;
  const touches = (serviceIds: readonly string[]) =>
    (!f.serviceId || serviceIds.includes(f.serviceId)) &&
    (!teamServices || serviceIds.some((s) => teamServices.has(s)));

  const incidents = input.incidents.filter(
    (i) =>
      inWindow(i.detectedAt) &&
      (f.severities.length === 0 || f.severities.includes(i.severity)) &&
      touches(i.serviceIds) &&
      (f.origin === 'ALL' || (f.origin === 'SIMULATED') === isSimulated(i)),
  );
  const ids = new Set(incidents.map((i) => i.id));
  // Demo-reset archives were closed without restoration: they are counted as incidents but never as resolved.
  const counted = incidents.filter((i) => !i.demoArchived);

  const acked = counted.filter((i) => i.acknowledgedAt);
  const mtta = mean(acked.map((i) => (ms(i.acknowledgedAt) - ms(i.detectedAt)) / 60_000));
  const restored = counted.filter((i) => i.restoredAt);
  const mttr = mean(restored.map((i) => (ms(i.restoredAt) - ms(i.detectedAt)) / 60_000));

  const bySeverity = Object.fromEntries(
    (['P1', 'P2', 'P3', 'P4'] as const).map((s) => [s, incidents.filter((i) => i.severity === s).length]),
  ) as Record<Severity, number>;

  const serviceCounts = new Map<string, number>();
  for (const i of incidents)
    for (const s of i.serviceIds) serviceCounts.set(s, (serviceCounts.get(s) ?? 0) + 1);
  const affectedServices = [...serviceCounts]
    .map(([serviceId, count]) => ({
      serviceId,
      name: input.services.find((s) => s.id === serviceId)?.name ?? serviceId,
      incidents: count,
    }))
    .sort((a, b) => b.incidents - a.incidents || a.serviceId.localeCompare(b.serviceId));

  // Deployments: change failure rate.
  const deployments = input.deployments.filter(
    (d) =>
      d.phase !== 'STARTED' &&
      inWindow(d.completedAt ?? d.startedAt) &&
      (!f.environment || (d.environment ?? 'production') === f.environment) &&
      touches([d.serviceId]),
  );
  const causeStatus = (d: DeploymentRecord) => {
    let s: 'CONFIRMED' | 'SUSPECTED' | null = null;
    for (const i of input.incidents) {
      const c = i.suspectedCauses.find((x) => x.id === `deployment:${d.deploymentId}`);
      if (c?.status === 'CONFIRMED') return 'CONFIRMED';
      if (c?.status === 'HYPOTHESIS') s = 'SUSPECTED';
    }
    return s;
  };
  const failedDeployments = deployments.filter(
    (d) => d.phase === 'FAILED' || d.phase === 'ROLLED_BACK' || causeStatus(d) === 'CONFIRMED',
  );
  const suspectedOnly = deployments.filter(
    (d) => !failedDeployments.includes(d) && causeStatus(d) === 'SUSPECTED',
  );

  // Releases: actual gate decisions of the latest assessment.
  const releases = input.releases.filter((r) => inWindow(r.createdAt) && touches(r.serviceIds));
  const assessed = releases.filter((r) => r.assessment);
  const blocked = assessed.filter((r) => r.assessment?.decision === 'BLOCKED');
  const gateCounts = new Map<string, number>();
  for (const r of blocked) {
    for (const g of r.assessment?.gateResults ?? []) {
      if (g.mandatory && (g.status === 'FAIL' || g.status === 'UNKNOWN')) {
        gateCounts.set(g.gateId, (gateCounts.get(g.gateId) ?? 0) + 1);
      }
    }
  }

  // Recovery verification rounds that reached a decision.
  // Rounds of the filtered incidents (an incident detected in the window keeps all its rounds).
  const rounds = counted.flatMap((i) => i.recoveryHistory ?? []);
  const confirmedRounds = rounds.filter((r) => r.outcome === 'CONFIRMED').length;
  const regressedAfterRestore = counted.filter((i) =>
    (i.recoveryHistory ?? []).some((r) => r.outcome === 'REGRESSED_AFTER_RESTORE'),
  );

  // Cross-team coordination (Jira response tasks of the filtered incidents).
  const tasks = input.tasks.filter((t) => ids.has(t.incidentId) && (!f.teamId || t.teamId === f.teamId));
  const teamsPerIncident = mean(
    incidents
      .map((i) => new Set(tasks.filter((t) => t.incidentId === i.id).map((t) => t.teamId)).size)
      .filter((n) => n > 0),
  );
  const ackMinutes = tasks
    .filter((t) => t.acknowledgedAt)
    .map((t) => (ms(t.acknowledgedAt) - ms(t.createdAt)) / 60_000);
  const byTeam = new Map<string, { tasks: number; acknowledged: number; done: number }>();
  for (const t of tasks) {
    const e = byTeam.get(t.teamId) ?? { tasks: 0, acknowledged: 0, done: 0 };
    e.tasks += 1;
    if (t.acknowledgedAt) e.acknowledged += 1;
    if (t.status === 'DONE') e.done += 1;
    byTeam.set(t.teamId, e);
  }

  const simulated = incidents.filter(isSimulated).length;
  return {
    filters: f,
    dataOrigin: {
      simulatedIncidents: simulated,
      otherIncidents: incidents.length - simulated,
      containsSimulatedData: simulated > 0 || deployments.some((d) => d.source === 'SIMULATOR'),
      note: 'Simulated incidents come from the monitoring simulator or in-app demo scenarios. They are real records in IncidentBridge, not production telemetry.',
    },
    truncated: input.truncated,
    incidents: {
      total: incidents.length,
      open: incidents.filter((i) => i.status !== 'CLOSED').length,
      bySeverity,
      p1p2: bySeverity.P1 + bySeverity.P2,
      archivedByDemoReset: incidents.length - counted.length,
    },
    mtta: metric(
      mtta,
      'minutes',
      acked.length,
      'Mean time from detection to first triage (acknowledgement), over acknowledged incidents.',
    ),
    mttr: metric(
      mttr,
      'minutes',
      restored.length,
      'Mean time from detection to restoration confirmed by the incident commander, over restored incidents. Demo-reset archives are excluded.',
    ),
    affectedServices,
    changeFailureRate: metric(
      pct(failedDeployments.length, deployments.length),
      'percent',
      deployments.length,
      'Completed deployments that failed, were rolled back, or were confirmed by a person as the cause of an incident, divided by all completed deployments. Suspected (unconfirmed) causes are not counted as failures.',
    ),
    deploymentsWithSuspectedCause: suspectedOnly.length,
    releasesBlockedByPolicy: {
      blocked: blocked.length,
      assessed: assessed.length,
      rate: metric(
        pct(blocked.length, assessed.length),
        'percent',
        assessed.length,
        'Releases whose latest policy assessment is BLOCKED (a failed or UNKNOWN mandatory gate), over assessed releases.',
      ),
      topBlockingGates: [...gateCounts]
        .map(([gateId, count]) => ({ gateId, count }))
        .sort((a, b) => b.count - a.count || a.gateId.localeCompare(b.gateId))
        .slice(0, 5),
    },
    recoverySuccessRate: metric(
      pct(confirmedRounds, rounds.length),
      'percent',
      rounds.length,
      'Recovery verification rounds that ended in a restoration confirmed by the incident commander, over all decided rounds (confirmed, failed or regressed after restore).',
    ),
    reopenedAfterRegression: {
      count: regressedAfterRestore.length,
      reopenedTotal: counted.filter((i) => i.reopenCount > 0).length,
      definition:
        'Incidents reopened because the recovery monitor detected a regression after restoration; reopenedTotal also counts manual reopens.',
    },
    crossTeam: {
      tasks: tasks.length,
      teamsPerIncident: metric(
        teamsPerIncident,
        'count',
        incidents.length,
        'Mean number of teams with a Jira response task, over incidents with at least one task.',
      ),
      timeToAcknowledge: metric(
        mean(ackMinutes),
        'minutes',
        ackMinutes.length,
        'Mean time from task creation to acknowledgement in Jira.',
      ),
      byTeam: [...byTeam]
        .map(([teamId, v]) => ({ teamId, ...v }))
        .sort((a, b) => b.tasks - a.tasks || a.teamId.localeCompare(b.teamId)),
    },
  };
}

export type ReliabilityReport = ReturnType<typeof computeReport>;
