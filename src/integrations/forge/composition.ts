/** Composition root: wires the Forge adapters into application services. A new instance is built per invocation. */
import { createIngestionRouter } from '../../modules/incident/application/ingestion-router';
import { IncidentService } from '../../modules/incident/application/incident-service';
import { MitigationService } from '../../modules/mitigation/application/mitigation-service';
import { OrchestrationService } from '../../modules/orchestration/application/orchestration-service';
import { ReleaseService } from '../../modules/release/application/release-service';
import { KvReliabilityHistory } from '../../modules/risk/application/history-store';
import { LearningService } from '../../modules/learning/application/learning-service';
import { CommandRunner } from '../../platform/application/command-runner';
import { AuditService } from '../../platform/audit/audit-service';
import { ChainedAuditStore } from '../../platform/audit/chain';
import { ConfigurationService } from '../../platform/configuration/configuration-service';
import { DemoService } from '../../platform/demo/demo-service';
import { systemClock, uuidGenerator } from '../../shared/system';
import { ForgeJiraTaskGateway } from './jira-tasks';
import { log } from './log';
import { ForgeJiraIssueLookup, ForgeQueuePublisher, JiraPlatformIdentity } from './platform';
import { ForgeEntityQuery, ForgeKeyValueStore, ForgeTransactionalStore } from './storage';

export function createAppServices() {
  // Every audit record written through this store is hash-chained per correlation id (FR-F4).
  const store = new ChainedAuditStore(new ForgeTransactionalStore());
  const query = new ForgeEntityQuery();
  const kv = new ForgeKeyValueStore();
  const publisher = new ForgeQueuePublisher();
  const identity = new JiraPlatformIdentity();
  const clock = systemClock;
  const ids = uuidGenerator;
  const runner = new CommandRunner({ store, publisher, clock, ids, log });
  const config = new ConfigurationService({ store, kv, publisher, clock, ids, log });
  const releases = new ReleaseService({
    runner,
    store,
    query,
    config,
    jira: new ForgeJiraIssueLookup(),
    history: new KvReliabilityHistory(kv),
    clock,
    ids,
  });
  const learning = new LearningService({
    runner,
    store,
    query,
    history: new KvReliabilityHistory(kv),
    config,
    clock,
    ids,
  });
  const orchestration = new OrchestrationService({
    runner,
    store,
    query,
    jira: new ForgeJiraTaskGateway(),
    config,
    clock,
    log,
    onTaskDone: (t) => learning.onTaskDone(t),
  });
  const incidents = new IncidentService({
    runner,
    store,
    query,
    kv,
    config,
    clock,
    ids,
    planner: orchestration,
  });
  const mitigations = new MitigationService({ runner, store, query, config, clock, ids });
  const ingest = createIngestionRouter(incidents, mitigations, releases);
  const audit = new AuditService({ query });
  const demo = new DemoService({ runner, kv, config, ingest, clock, ids });
  return {
    store,
    kv,
    publisher,
    identity,
    config,
    releases,
    incidents,
    orchestration,
    mitigations,
    learning,
    audit,
    ingest,
    demo,
    clock,
    ids,
  };
}

export type AppServices = ReturnType<typeof createAppServices>;
