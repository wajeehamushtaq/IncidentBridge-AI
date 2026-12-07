/**
 * Demo environment support (docs/specifications/demo-environment.md). Only works when:
 * - the caller is ADMIN (permission matrix),
 * - the active configuration has organization.demoMode = true,
 * - the services referenced by the seed exist in the active configuration.
 * All data is synthetic and labelled. The seed is idempotent (upsert by id).
 */
import type { IngestionEvent } from '../../contracts/ingestion';
import { KvReliabilityHistory } from '../../modules/risk/application/history-store';
import type { Clock, IdGenerator, KeyValueStore } from '../../shared/ports';
import { AppError } from '../../shared/result';
import type { CommandRunner } from '../application/command-runner';
import { assertAuthorized } from '../authorization/authorize';
import type { ActorContext } from '../authorization/roles';
import type { ActiveConfiguration } from '../configuration/configuration-service';
import { buildScenario, DEMO_SCENARIOS, type DemoScenarioKey } from './scenarios';

export const DEMO_MARKER_KEY = 'demo:marker';
export const DEMO_SEED_VERSION = 1;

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
    },
  ) {}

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
