import type {
  AlertSignal,
  OrganizationConfiguration,
  ServiceConfig,
  Severity,
} from '../../../platform/configuration/schema';

/** FR-B3: first matching configured rule wins; unregistered services fall back to the default severity. */
export function mapSeverity(
  config: Pick<OrganizationConfiguration, 'services' | 'severityRules' | 'defaultSeverity'>,
  alert: { signal: AlertSignal; serviceId: string },
): Severity {
  const service = config.services.find((s) => s.id === alert.serviceId);
  for (const rule of config.severityRules) {
    const w = rule.when;
    if (w.signals && !w.signals.includes(alert.signal)) continue;
    if (w.maxTier !== undefined && (!service || service.tier > w.maxTier)) continue;
    if (w.customerFacing !== undefined && (!service || service.customerFacing !== w.customerFacing)) continue;
    return rule.severity;
  }
  return config.defaultSeverity;
}

/** FR-B5: observed services plus every registered service that (transitively) depends on them. */
export function affectedServices(services: readonly ServiceConfig[], observed: readonly string[]): string[] {
  const out = new Set(observed);
  const queue = [...observed];
  while (queue.length > 0) {
    const s = queue.shift() as string;
    for (const svc of services) {
      if (svc.dependsOn.includes(s) && !out.has(svc.id)) {
        out.add(svc.id);
        queue.push(svc.id);
      }
    }
  }
  return [...out];
}

/** Services the observed services (transitively) depend on. */
export function dependenciesOf(services: readonly ServiceConfig[], observed: readonly string[]): Set<string> {
  const byId = new Map(services.map((s) => [s.id, s]));
  const out = new Set<string>();
  const queue = [...observed];
  while (queue.length > 0) {
    const s = queue.shift() as string;
    for (const d of byId.get(s)?.dependsOn ?? []) {
      if (!out.has(d) && !observed.includes(d)) {
        out.add(d);
        queue.push(d);
      }
    }
  }
  return out;
}
