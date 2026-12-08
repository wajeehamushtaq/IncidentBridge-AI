/**
 * Demo environment support (docs/specifications/demo-environment.md). Only works when:
 * - the caller is ADMIN (permission matrix),
 * - the active configuration has organization.demoMode = true,
 * - the services referenced by the seed exist in the active configuration.
 * All data is synthetic and labelled. The seed is idempotent (upsert by id).
 */
import type { IngestionEvent } from '../../contracts/ingestion';
import { KvReliabilityHistory } from '../../modules/risk/application/history-store';
import { TELEMETRY_PROFILES, type TelemetryProfile } from '../../modules/recovery/domain/monitoring';
import type { Clock, IdGenerator, KeyValueStore } from '../../shared/ports';
import { AppError } from '../../shared/result';
import type { CommandRunner } from '../application/command-runner';
import { assertAuthorized } from '../authorization/authorize';
import type { ActorContext } from '../authorization/roles';
import type { ActiveConfiguration } from '../configuration/configuration-service';
import { DEMO_INCIDENT_KEY, DEMO_RUN_KEY } from './keys';
import { buildScenario, DEMO_SCENARIOS, type DemoScenarioKey } from './scenarios';

/** What the demo service may do with incidents: read their status, and archive simulated ones (guarded there). */
export interface DemoIncidentPort {
  status(incidentId: string): Promise<string | undefined>;
  archive(actor: ActorContext, incidentId: string): Promise<unknown>;
}

interface RunRecord {
  scenario: DemoScenarioKey;
  incidentIds: string[];
  at: string;
  by: string;
}

export const DEMO_MARKER_KEY = 'demo:marker';
export const DEMO_SEED_VERSION = 1;
/** Same key as the simulated monitoring provider reads (src/integrations/simulated/monitoring-provider.ts). */
export const TELEMETRY_PROFILE_KEY = (serviceId: string) => `demo:telemetry:${serviceId}`;

export class DemoService {
  constructor(
    private readonly deps: {
      runner: CommandRunner;
      kv: KeyValueStore;
      config: { getActive(): Promise<ActiveConfiguration | undefined> };
      /** The ingestion router (same pipeline as signed alerts). Needed only for runScenario. */
      ingest?: (event: IngestionEvent) => Promise<unknown>;
      clock?: Clock;
      ids?: IdGenerator;
      /** Needed for the duplicate-run guard and reset. */
      incidents?: DemoIncidentPort;
    },
  ) {}

  /** Scenario catalogue with descriptions, expected outcomes and the open incidents of the latest run. */
  async listScenarios(actor: ActorContext) {
    assertAuthorized(actor, 'demo.seed');
    const scenarios = await Promise.all(
      DEMO_SCENARIOS.map(async (d) => {
        const run = await this.deps.kv.get<RunRecord>(DEMO_RUN_KEY(d.key));
        return {
          key: d.key,
          label: d.label,
          title: d.title,
          description: d.description,
          expected: [...d.expected],
          lastRun: run ? { at: run.at, incidentIds: run.incidentIds, open: await this.openOf(run) } : null,
        };
      }),
    );
    return { scenarios };
  }

  private async openOf(run: RunRecord): Promise<string[]> {
    const port = this.deps.incidents;
    if (!port) return [];
    const statuses = await Promise.all(run.incidentIds.map((id) => port.status(id)));
    return run.incidentIds.filter((_, i) => statuses[i] !== undefined && statuses[i] !== 'CLOSED');
  }

  /**
   * Runs a simulated scenario through the real ingestion pipeline (admin, demo mode only).
   * Judges can exercise the incident flow without the signing secret. Every run creates new events.
   */
  async runScenario(
    actor: ActorContext,
    scenario: DemoScenarioKey,
  ): Promise<{ scenario: DemoScenarioKey; incidentIds: string[]; results: unknown[] }> {
    const { ingest, clock, ids } = this.deps;
    return this.deps.runner.execute(
      {
        actor,
        action: 'demo.runScenario',
        targetType: 'Demo',
        targetId: scenario,
        correlationId: `demo:${scenario}`,
      },
      async () => {
        assertAuthorized(actor, 'demo.seed');
        const active = await this.deps.config.getActive();
        if (!active?.config.organization.demoMode) {
          throw new AppError(
            'FORBIDDEN',
            'Simulated scenarios can only run when demo mode is enabled in the configuration.',
          );
        }
        if (!ingest || !clock || !ids) throw new AppError('INTERNAL', 'Scenario runner is not wired.');
        const def = DEMO_SCENARIOS.find((s) => s.key === scenario);
        if (!def) throw new AppError('VALIDATION_ERROR', 'Unknown scenario.');
        // Duplicate-run guard: a second run while the first is open would attach its evidence to the old incident.
        const previous = await this.deps.kv.get<RunRecord>(DEMO_RUN_KEY(scenario));
        const stillOpen = previous ? await this.openOf(previous) : [];
        if (stillOpen.length > 0) {
          throw new AppError(
            'PRECONDITION_FAILED',
            `A previous run of this scenario is still open: ${stillOpen.join(', ')}.`,
            [
              'Finish or close that incident, or use "Reset demo" to archive simulated incidents, then run again.',
            ],
          );
        }
        const events = buildScenario(scenario, clock.now(), () => ids.next());
        const services = new Set(active.config.services.map((s) => s.id));
        const missing = [...new Set(events.map((e) => ('service' in e.data ? e.data.service : '')))].filter(
          (s) => s && !services.has(s),
        );
        if (missing.length > 0) {
          throw new AppError(
            'PRECONDITION_FAILED',
            `This scenario needs the NexaWork services. Missing: ${missing.join(', ')}.`,
          );
        }
        const results: unknown[] = [];
        for (const e of events) results.push(await ingest(e));
        const incidentIds = [
          ...new Set(
            results
              .map((r) => (r as { incidentId?: string }).incidentId)
              .filter((x): x is string => typeof x === 'string'),
          ),
        ];
        const record: RunRecord = {
          scenario,
          incidentIds,
          at: clock.now().toISOString(),
          by: actor.accountId,
        };
        await this.deps.kv.set(DEMO_RUN_KEY(scenario), record);
        for (const id of incidentIds)
          await this.deps.kv.set(DEMO_INCIDENT_KEY(id), { scenario, at: record.at });
        return {
          result: { scenario, incidentIds, results },
          writes: [],
          events: [],
          policyVersion: active.version,
          reasons: [`Simulated scenario: ${def.title}`],
        };
      },
    );
  }

  /**
   * One-click demo reset (ADMIN, demo mode). Archives the open incidents of recorded scenario runs through the
   * guarded `archiveSimulated` workflow transition (each one audited), clears the run guards and the simulated
   * telemetry profiles. It never deletes audit records, Jira issues or configuration.
   */
  async reset(actor: ActorContext) {
    const plan = await this.deps.runner.execute(
      { actor, action: 'demo.reset', targetType: 'Demo', targetId: 'reset', correlationId: 'demo:reset' },
      async () => {
        assertAuthorized(actor, 'demo.reset');
        const active = await this.requireDemo();
        if (!this.deps.incidents) throw new AppError('INTERNAL', 'Demo reset is not wired.');
        const runs = (
          await Promise.all(DEMO_SCENARIOS.map((d) => this.deps.kv.get<RunRecord>(DEMO_RUN_KEY(d.key))))
        ).filter((r): r is RunRecord => !!r);
        const open = [...new Set((await Promise.all(runs.map((r) => this.openOf(r)))).flat())];
        return {
          result: { runs: runs.length, open, services: active.config.services.map((s) => s.id) },
          writes: [],
          events: [],
          policyVersion: active.version,
          reasons: [
            `Demo reset: ${open.length} open simulated incident(s) to archive from ${runs.length} run(s).`,
          ],
        };
      },
    );
    const port = this.deps.incidents;
    const archived: string[] = [];
    const failed: { incidentId: string; reason: string }[] = [];
    for (const id of plan.open) {
      try {
        if (!port) throw new AppError('INTERNAL', 'Demo reset is not wired.');
        await port.archive(actor, id);
        archived.push(id);
      } catch (err) {
        failed.push({
          incidentId: id,
          reason: err instanceof AppError ? err.message : 'Could not be archived.',
        });
      }
    }
    if (failed.length === 0) {
      for (const d of DEMO_SCENARIOS) await this.deps.kv.delete(DEMO_RUN_KEY(d.key));
    }
    for (const s of plan.services) await this.deps.kv.delete(TELEMETRY_PROFILE_KEY(s));
    return {
      archived,
      failed,
      telemetryProfilesReset: plan.services.length,
      kept: 'Audit records, Jira issues, releases and configuration are kept.',
    };
  }

  /** Simulated telemetry profile per service (demo mode). Default RECOVERING. */
  async getTelemetryProfiles(
    actor: ActorContext,
  ): Promise<{ profiles: { serviceId: string; name: string; profile: TelemetryProfile }[] }> {
    assertAuthorized(actor, 'demo.seed');
    const active = await this.requireDemo();
    const profiles = await Promise.all(
      active.config.services.map(async (s) => {
        const p = await this.deps.kv.get<{ profile: TelemetryProfile }>(TELEMETRY_PROFILE_KEY(s.id));
        return {
          serviceId: s.id,
          name: s.name,
          profile: p && TELEMETRY_PROFILES.includes(p.profile) ? p.profile : ('RECOVERING' as const),
        };
      }),
    );
    return { profiles };
  }

  /** Chooses how the SIMULATED monitoring provider behaves for a service. Audited; demo mode only. */
  async setTelemetryProfile(actor: ActorContext, serviceId: string, profile: TelemetryProfile) {
    return this.deps.runner.execute(
      {
        actor,
        action: 'demo.setTelemetryProfile',
        targetType: 'Demo',
        targetId: serviceId,
        correlationId: 'demo:telemetry',
      },
      async () => {
        assertAuthorized(actor, 'demo.seed');
        const active = await this.requireDemo();
        if (!active.config.services.some((s) => s.id === serviceId)) {
          throw new AppError('VALIDATION_ERROR', `Unknown service '${serviceId}'.`);
        }
        await this.deps.kv.set(TELEMETRY_PROFILE_KEY(serviceId), { profile, setBy: actor.accountId });
        return {
          result: { serviceId, profile },
          writes: [],
          events: [],
          policyVersion: active.version,
          reasons: [`Simulated telemetry for ${serviceId} set to ${profile}.`],
        };
      },
    );
  }

  private async requireDemo(): Promise<ActiveConfiguration> {
    const active = await this.deps.config.getActive();
    if (!active?.config.organization.demoMode) {
      throw new AppError('FORBIDDEN', 'Simulated telemetry is only available when demo mode is enabled.');
    }
    return active;
  }

  /** Seeds the synthetic incident history used by Scenario 1. */
  async seedHistory(actor: ActorContext): Promise<{ seeded: string[]; seedVersion: number }> {
    return this.deps.runner.execute(
      {
        actor,
        action: 'demo.seed',
        targetType: 'Demo',
        targetId: 'nexawork',
        correlationId: 'demo:nexawork',
      },
      async () => {
        assertAuthorized(actor, 'demo.seed');
        const active = await this.deps.config.getActive();
        if (!active?.config.organization.demoMode) {
          throw new AppError(
            'FORBIDDEN',
            'Demo data can only be seeded when demo mode is enabled in the configuration.',
          );
        }
        if (!active.config.services.some((s) => s.id === 'booking-api')) {
          throw new AppError(
            'PRECONDITION_FAILED',
            'The NexaWork template (with service booking-api) must be active.',
          );
        }
        const history = new KvReliabilityHistory(this.deps.kv);
        await history.record('booking-api', {
          incidents: [
            {
              id: 'DEMO-INC-031',
              title: '[Demo] Booking API connection pool exhaustion',
              serviceIds: ['booking-api', 'database-infrastructure'],
              tags: ['db-connection', 'capacity'],
              occurredAt: '2026-10-14T08:12:00.000Z',
              severity: 'P1',
            },
          ],
          preventionActions: [
            {
              id: 'DEMO-PA-007',
              title: '[Demo] Load-test connection pool limits before connection-handling releases',
              serviceId: 'booking-api',
              status: 'OPEN',
            },
          ],
        });
        await this.deps.kv.set(DEMO_MARKER_KEY, {
          seedVersion: DEMO_SEED_VERSION,
          seededBy: actor.accountId,
        });
        return {
          result: { seeded: ['DEMO-INC-031', 'DEMO-PA-007'], seedVersion: DEMO_SEED_VERSION },
          writes: [],
          events: [],
          policyVersion: active.version,
          reasons: ['Synthetic demo history seeded (Scenario 1).'],
        };
      },
    );
  }
}
