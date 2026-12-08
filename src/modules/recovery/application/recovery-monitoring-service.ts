/**
 * Recovery Verification Engine application service (docs/specifications/recovery-verification.md).
 * Applies metric samples to the recovery monitor of open incidents, decides MONITORING_HEALTHY from the recovery
 * policy, and records every decision (evidence, audit record, versioned event) in the same unit of work.
 *
 * Sources of samples:
 * - signed `MetricSample` ingestion events (HMAC-authenticated push),
 * - pulls from the configured MonitoringProvider (button "Collect telemetry", and the scheduled sweep).
 * Restoration itself is still confirmed by the incident commander: this service never restores an incident.
 */
import type { CommandRunner } from '../../../platform/application/command-runner';
import { assertAuthorized } from '../../../platform/authorization/authorize';
import { SIMULATOR_ACTOR, type ActorContext } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type { AnyNewEvent } from '../../../platform/events/registry';
import type { Clock, EntityQuery, IdGenerator, TransactionalStore } from '../../../shared/ports';
import { AppError } from '../../../shared/result';
import { INCIDENT_ENTITY, toIncidentRecord } from '../../incident/application/incident-service';
import * as incidentDomain from '../../incident/domain/incident';
import type { Incident, IncidentEvidence } from '../../incident/domain/types';
import {
  addSamples,
  evaluateMonitor,
  explainMonitor,
  type MetricSample,
  type RecoveryMonitor,
} from '../domain/monitoring';
import type { MonitoringProvider } from './ports';

type NewEvt = Omit<AnyNewEvent, 'correlationId' | 'actor'>;
const RETRIES = 4;
const MAX_INCIDENTS_PER_SWEEP = 20;

export interface RecoveryMonitoringDeps {
  runner: CommandRunner;
  store: TransactionalStore;
  query: EntityQuery;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  clock: Clock;
  ids: IdGenerator;
  /** Provider for the active configuration, or null when none is configured (real providers are Planned). */
  provider: (active: ActiveConfiguration) => MonitoringProvider | null;
}

export interface MonitorUpdateResult {
  incidentId: string;
  accepted: number;
  duplicates: number;
  ignored: { sampleId: string; reason: string }[];
  status: RecoveryMonitor['status'];
  effect: incidentDomain.MonitorApplication['effect'];
}

const watching = (i: Incident) =>
  !!i.recovery?.monitor &&
  (i.status === 'VERIFYING' || (i.status === 'RESTORED' && !!i.recovery.monitor.restoredAt));

export class RecoveryMonitoringService {
  constructor(private readonly deps: RecoveryMonitoringDeps) {}

  /** Signed MetricSample push. Applies the sample to every open incident whose monitor covers the service. */
  async ingestSamples(samples: Omit<MetricSample, 'receivedAt'>[]): Promise<{
    status: 'accepted' | 'ignored' | 'duplicate';
    detail: string;
    results: MonitorUpdateResult[];
  }> {
    const serviceIds = new Set(samples.map((s) => s.serviceId));
    const candidates = (await this.openMonitored()).filter((i) =>
      i.recovery?.monitor?.services.some((s) => serviceIds.has(s.serviceId)),
    );
    if (candidates.length === 0) {
      return {
        status: 'ignored',
        detail: 'No incident is monitoring recovery for this service.',
        results: [],
      };
    }
    const results: MonitorUpdateResult[] = [];
    for (const incident of candidates) {
      const r = await this.update(incident.id, SIMULATOR_ACTOR, 'simulator', samples);
      if (r) results.push(r);
    }
    const allDuplicates = results.length > 0 && results.every((r) => r.accepted === 0 && r.duplicates > 0);
    return {
      status: results.some((r) => r.accepted > 0) ? 'accepted' : allDuplicates ? 'duplicate' : 'ignored',
      detail:
        results.map((r) => `${r.incidentId}: ${r.accepted} accepted, ${r.status}`).join('; ') || 'No change.',
      results,
    };
  }

  /** User command: pull samples from the configured provider for one incident (demo: SIMULATED provider). */
  async collect(actor: ActorContext, incidentId: string): Promise<MonitorUpdateResult> {
    assertAuthorized(actor, 'recovery.collectTelemetry');
    const active = await this.requireConfig();
    const provider = this.deps.provider(active);
    if (!provider) {
      throw new AppError(
        'PRECONDITION_FAILED',
        'No monitoring provider is configured. In demo mode the simulated provider is used; real providers are planned.',
      );
    }
    const rec = await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, incidentId);
    if (!rec) throw new AppError('NOT_FOUND', 'Incident not found.');
    if (!watching(rec.payload)) {
      throw new AppError(
        'PRECONDITION_FAILED',
        'This incident has no recovery monitor in progress (it starts when a mitigation succeeds).',
      );
    }
    const samples = await this.pull(provider, rec.payload.recovery?.monitor as RecoveryMonitor);
    const result = await this.update(incidentId, actor, 'user', samples);
    if (!result) throw new AppError('CONFLICT', 'The incident changed concurrently. Try again.');
    return result;
  }

  /** Scheduled sweep: pulls from the provider (if any) and applies recovery timeouts. Never throws per incident. */
  async sweep(): Promise<{ checked: number; updated: number; errors: number }> {
    const active = await this.deps.config.getActive();
    if (!active) return { checked: 0, updated: 0, errors: 0 };
    const provider = this.deps.provider(active);
    const open = (await this.openMonitored()).slice(0, MAX_INCIDENTS_PER_SWEEP);
    let updated = 0;
    let errors = 0;
    for (const incident of open) {
      try {
        const samples = provider
          ? await this.pull(provider, incident.recovery?.monitor as RecoveryMonitor)
          : [];
        const r = await this.update(incident.id, SIMULATOR_ACTOR, 'system', samples);
        if (r && (r.accepted > 0 || r.effect !== 'NONE')) updated += 1;
      } catch {
        errors += 1;
      }
    }
    return { checked: open.length, updated, errors };
  }

  // ---------------- internals ----------------

  private async pull(provider: MonitoringProvider, monitor: RecoveryMonitor) {
    const now = this.deps.clock.now();
    const anchor = new Date(monitor.notBefore);
    const out: Omit<MetricSample, 'receivedAt'>[] = [];
    for (const s of monitor.services) {
      if (s.status === 'REGRESSED' || s.status === 'RECOVERY_FAILED') continue;
      const last = s.samples.at(-1)?.observedAt;
      const from = new Date(
        Math.max(Date.parse(monitor.restoredAt ?? monitor.notBefore), last ? Date.parse(last) + 1 : 0),
      );
      out.push(...(await provider.collect({ serviceId: s.serviceId, from, to: now, anchor })));
    }
    return out;
  }

  /** Applies samples (possibly none: re-evaluation for timeouts) with optimistic concurrency and retries. */
  private async update(
    incidentId: string,
    actor: ActorContext,
    actorType: 'user' | 'system' | 'simulator',
    raw: Omit<MetricSample, 'receivedAt'>[],
  ): Promise<MonitorUpdateResult | null> {
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const rec = await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, incidentId);
      const incident = rec?.payload;
      if (!incident || !watching(incident)) return null;
      const before = incident.recovery?.monitor as RecoveryMonitor;
      const now = this.deps.clock.now();
      const samples = raw.map((s) => ({ ...s, receivedAt: now.toISOString() }));
      const added = samples.length
        ? addSamples(before, samples, now)
        : { monitor: evaluateMonitor(before, now), accepted: [], duplicates: [], ignored: [] };
      const monitor = added.monitor;
      const decided = monitor.status !== before.status;
      const base = {
        incidentId,
        accepted: added.accepted.length,
        duplicates: added.duplicates.length,
        ignored: added.ignored,
        status: monitor.status,
      };
      if (added.accepted.length === 0 && !decided) return { ...base, effect: 'NONE' };

      const simulated = monitor.services.some((s) => s.samples.some((x) => x.sourceKind === 'SIMULATED'));
      const explanation = explainMonitor(monitor);
      let working = incident;
      let evidenceId: string | null = null;
      if (decided) {
        const evidence: IncidentEvidence = {
          id: this.deps.ids.next(),
          kind: 'METRIC',
          source: simulated ? 'SIMULATOR' : 'USER',
          summary: `${simulated ? '[Simulated telemetry] ' : ''}${explanation.join(' ')}`.slice(0, 1000),
          serviceId: monitor.services[0]?.serviceId ?? null,
          observedAt: now.toISOString(),
          submittedBy: 'system:recovery-engine',
          ref: 'recovery-monitor',
        };
        evidenceId = evidence.id;
        // The evidence list is bounded; a full list must not block a recovery decision.
        if (incident.evidence.length < incidentDomain.MAX_EVIDENCE && incident.status !== 'CLOSED') {
          working = incidentDomain.addEvidence(incident, evidence, now);
        }
      }
      const applied = incidentDomain.applyMonitor(
        working,
        monitor,
        { evidenceRef: evidenceId ?? 'recovery-monitor', note: explanation.slice(1).join(' ').slice(0, 480) },
        now,
      );
      const saved = { ...applied.incident, version: incident.version + 1 };
      const events = this.events(incident, saved, monitor, applied.effect, decided, simulated);
      try {
        await this.deps.runner.execute(
          {
            actor,
            actorType,
            action: 'recovery.recordMetrics',
            targetType: 'Incident',
            targetId: incidentId,
            correlationId: `incident:${incidentId}`,
          },
          async () => ({
            result: null,
            writes: [
              {
                entityName: INCIDENT_ENTITY,
                key: incidentId,
                record: toIncidentRecord(saved),
                expectedVersion: incident.version,
              },
            ],
            events,
            reasons: [
              `${added.accepted.length} sample(s) accepted, ${added.duplicates.length} duplicate(s), ${added.ignored.length} ignored${simulated ? ' (SIMULATED telemetry)' : ''}.`,
              ...(decided ? explanation : []),
              ...(applied.effect !== 'NONE' ? [`Effect: ${applied.effect}.`] : []),
            ],
            ...(evidenceId ? { evidenceRefs: [evidenceId] } : {}),
          }),
        );
        return { ...base, effect: applied.effect };
      } catch (err) {
        if (err instanceof AppError && err.code === 'CONFLICT') continue;
        throw err;
      }
    }
    return null;
  }

  private events(
    before: Incident,
    after: Incident,
    monitor: RecoveryMonitor,
    effect: incidentDomain.MonitorApplication['effect'],
    decided: boolean,
    simulated: boolean,
  ): NewEvt[] {
    const v = after.version;
    const ref = { incidentId: after.id, title: after.title };
    const out: NewEvt[] = [];
    const round = after.recovery?.round ?? before.recovery?.round ?? 1;
    if (decided || effect !== 'NONE') {
      out.push({
        key: 'RecoveryMonitorEvaluated@1',
        aggregateType: 'Incident',
        aggregateId: after.id,
        aggregateVersion: v,
        payload: {
          ...ref,
          round,
          status: monitor.status,
          effect,
          services: monitor.services.map((s) => ({ serviceId: s.serviceId, status: s.status })),
          simulated,
        },
      } as NewEvt);
    }
    if (effect === 'CHECK_PASSED' || effect === 'CHECK_FAILED') {
      const check = after.recovery?.checks.find((c) => c.requirement === 'MONITORING_HEALTHY');
      out.push({
        key: 'RecoveryEvidenceReceived@1',
        aggregateType: 'Incident',
        aggregateId: after.id,
        aggregateVersion: v,
        payload: {
          ...ref,
          checkId: check?.id ?? 'MONITORING_HEALTHY',
          outcome: effect === 'CHECK_PASSED' ? 'PASSED' : 'FAILED',
        },
      } as NewEvt);
    }
    if (effect === 'CHECK_FAILED') {
      out.push({
        key: 'RecoveryVerificationFailed@1',
        aggregateType: 'Incident',
        aggregateId: after.id,
        aggregateVersion: v,
        payload: {
          ...ref,
          round,
          failedChecks: (after.recovery?.checks ?? []).filter((c) => c.status === 'FAILED').map((c) => c.id),
        },
      } as NewEvt);
    }
    if (effect === 'REOPENED') {
      out.push({
        key: 'IncidentReopened@1',
        aggregateType: 'Incident',
        aggregateId: after.id,
        aggregateVersion: v,
        payload: { ...ref, reason: 'Regression detected by the recovery policy after restoration.' },
      } as NewEvt);
    }
    return out;
  }

  private async openMonitored(): Promise<Incident[]> {
    const page = await this.deps.query.list<Incident>(INCIDENT_ENTITY, {
      index: 'by-open-updated',
      partition: ['yes'],
      limit: 50,
      sort: 'DESC',
    });
    // Index queries are eventually consistent: re-read each candidate by key before deciding.
    const fresh = await Promise.all(
      page.items
        .filter((i) => watching(i.payload))
        .map((i) => this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, i.payload.id)),
    );
    return fresh.map((r) => r?.payload).filter((i): i is Incident => !!i && watching(i));
  }

  private async requireConfig(): Promise<ActiveConfiguration> {
    const active = await this.deps.config.getActive();
    if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured yet.');
    return active;
  }
}
