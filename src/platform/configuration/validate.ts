import { configurationSchema, RISK_FACTORS, type OrganizationConfiguration } from './schema';

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** Present only when valid. */
  config?: OrganizationConfiguration;
}

const formatPath = (path: readonly PropertyKey[]): string =>
  path.reduce<string>(
    (acc, p) => (typeof p === 'number' ? `${acc}[${p}]` : acc ? `${acc}.${String(p)}` : String(p)),
    '',
  );

function duplicates<T>(
  items: readonly T[],
  key: (t: T) => string,
  pathOf: (i: number) => string,
): ValidationIssue[] {
  const seen = new Set<string>();
  const out: ValidationIssue[] = [];
  items.forEach((it, i) => {
    const k = key(it);
    if (seen.has(k)) out.push({ path: pathOf(i), message: `Duplicate '${k}'.` });
    seen.add(k);
  });
  return out;
}

function findCycle(graph: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (n: string): string[] | undefined => {
    if (state.get(n) === 'done') return undefined;
    if (state.get(n) === 'visiting') return [...stack.slice(stack.indexOf(n)), n];
    state.set(n, 'visiting');
    stack.push(n);
    for (const m of graph.get(n) ?? []) {
      const c = graph.has(m) ? visit(m) : undefined;
      if (c) return c;
    }
    stack.pop();
    state.set(n, 'done');
    return undefined;
  };
  for (const n of graph.keys()) {
    const c = visit(n);
    if (c) return c;
  }
  return undefined;
}

/** Structural (Zod) and semantic validation. Activation is allowed only when `valid` is true. */
export function validateConfiguration(input: unknown): ValidationResult {
  const parsed = configurationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => ({ path: formatPath(i.path) || '(root)', message: i.message })),
      warnings: [],
    };
  }
  const c = parsed.data;
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const serviceIds = new Set(c.services.map((s) => s.id));
  const teamIds = new Set(c.teams.map((t) => t.id));

  errors.push(
    ...duplicates(
      c.services,
      (s) => s.id,
      (i) => `services[${i}].id`,
    ),
  );
  errors.push(
    ...duplicates(
      c.teams,
      (t) => t.id,
      (i) => `teams[${i}].id`,
    ),
  );
  errors.push(
    ...duplicates(
      c.roleAssignments,
      (r) => r.accountId,
      (i) => `roleAssignments[${i}].accountId`,
    ),
  );
  errors.push(
    ...duplicates(
      c.riskConfig.gates,
      (g) => g.id,
      (i) => `riskConfig.gates[${i}].id`,
    ),
  );
  if (new Set(c.tags).size !== c.tags.length) errors.push({ path: 'tags', message: 'Tags must be unique.' });

  c.services.forEach((s, i) => {
    if (!teamIds.has(s.ownerTeamId)) {
      errors.push({ path: `services[${i}].ownerTeamId`, message: `Unknown team '${s.ownerTeamId}'.` });
    }
    const bad = s.dependsOn.filter((d) => d === s.id || !serviceIds.has(d));
    if (bad.length > 0) {
      errors.push({ path: `services[${i}].dependsOn`, message: `Invalid dependencies: ${bad.join(', ')}.` });
    }
  });
  const cycle = findCycle(new Map(c.services.map((s) => [s.id, s.dependsOn.filter((d) => d !== s.id)])));
  if (cycle) errors.push({ path: 'services', message: `Dependency cycle: ${cycle.join(' -> ')}.` });

  c.teams.forEach((t, i) => {
    if (t.defaultAssigneeAccountId && !t.memberAccountIds.includes(t.defaultAssigneeAccountId)) {
      errors.push({
        path: `teams[${i}].defaultAssigneeAccountId`,
        message: 'Default assignee must be a team member.',
      });
    }
  });

  if (!c.roleAssignments.some((r) => r.roles.includes('ADMIN'))) {
    errors.push({ path: 'roleAssignments', message: 'At least one account must have the ADMIN role.' });
  }

  const total = RISK_FACTORS.reduce((sum, k) => sum + c.riskConfig.weights[k], 0);
  if (Math.abs(total - 100) > 1e-9) {
    errors.push({
      path: 'riskConfig.weights',
      message: `Risk weights must sum to 100 (currently ${total}).`,
    });
  }
  const { medium, high, critical } = c.riskConfig.bands;
  if (!(medium < high && high < critical)) {
    errors.push({
      path: 'riskConfig.bands',
      message: 'Band thresholds must be strictly ascending (medium < high < critical).',
    });
  }
  c.riskConfig.freezeWindows.forEach((w, i) => {
    if (Date.parse(w.end) <= Date.parse(w.start)) {
      errors.push({
        path: `riskConfig.freezeWindows[${i}]`,
        message: 'Freeze window must end after it starts.',
      });
    }
  });
  c.riskConfig.gates.forEach((g, i) => {
    const unknown = (g.when.serviceIds ?? []).filter((s) => !serviceIds.has(s));
    if (unknown.length > 0) {
      errors.push({
        path: `riskConfig.gates[${i}].when.serviceIds`,
        message: `Unknown services: ${unknown.join(', ')}.`,
      });
    }
  });

  errors.push(
    ...duplicates(
      c.responsePolicies,
      (p) => p.id,
      (i) => `responsePolicies[${i}].id`,
    ),
  );
  c.responsePolicies.forEach((p, i) => {
    const keys = new Set<string>();
    p.tasks.forEach((t, j) => {
      const path = `responsePolicies[${i}].tasks[${j}]`;
      if (keys.has(t.key)) errors.push({ path: `${path}.key`, message: `Duplicate task key '${t.key}'.` });
      keys.add(t.key);
      if (!teamIds.has(t.teamId))
        errors.push({ path: `${path}.teamId`, message: `Unknown team '${t.teamId}'.` });
    });
    p.tasks.forEach((t, j) => {
      const bad = t.dependsOn.filter((d) => d === t.key || !keys.has(d));
      if (bad.length > 0) {
        errors.push({
          path: `responsePolicies[${i}].tasks[${j}].dependsOn`,
          message: `Invalid dependencies: ${bad.join(', ')}.`,
        });
      }
    });
    const cyc = findCycle(new Map(p.tasks.map((t) => [t.key, t.dependsOn.filter((d) => d !== t.key)])));
    if (cyc)
      errors.push({
        path: `responsePolicies[${i}].tasks`,
        message: `Task dependency cycle: ${cyc.join(' -> ')}.`,
      });
  });
  if (c.mitigationExecutorTeamId && !teamIds.has(c.mitigationExecutorTeamId)) {
    errors.push({
      path: 'mitigationExecutorTeamId',
      message: `Unknown team '${c.mitigationExecutorTeamId}'.`,
    });
  }
  if (c.jira !== null && c.responsePolicies.length === 0) {
    warnings.push({
      path: 'responsePolicies',
      message: 'No response policies: incidents will not create team tasks.',
    });
  }

  if (c.approvalPolicy.mitigation.P1.length === 0) {
    errors.push({
      path: 'approvalPolicy.mitigation.P1',
      message: 'P1 mitigations must require at least one approver role.',
    });
  }
  if (c.recoveryRequirements.P1.length === 0) {
    errors.push({
      path: 'recoveryRequirements.P1',
      message: 'P1 incidents must have at least one recovery requirement.',
    });
  }

  // ---------- Recovery policies (Recovery Verification Engine) ----------
  errors.push(
    ...duplicates(
      c.recoveryPolicies,
      (p) => p.id,
      (i) => `recoveryPolicies[${i}].id`,
    ),
  );
  if (c.recoveryPolicies.filter((p) => p.isDefault).length > 1) {
    errors.push({ path: 'recoveryPolicies', message: 'At most one recovery policy can be the default.' });
  }
  const covered = new Map<string, string>();
  c.recoveryPolicies.forEach((p, i) => {
    const path = `recoveryPolicies[${i}]`;
    const unknown = p.serviceIds.filter((s) => !serviceIds.has(s));
    if (unknown.length > 0)
      errors.push({ path: `${path}.serviceIds`, message: `Unknown services: ${unknown.join(', ')}.` });
    for (const s of p.serviceIds) {
      const other = covered.get(s);
      if (other)
        errors.push({
          path: `${path}.serviceIds`,
          message: `Service '${s}' is already covered by recovery policy '${other}'.`,
        });
      covered.set(s, p.id);
    }
    if (p.serviceIds.length === 0 && !p.isDefault) {
      errors.push({
        path: `${path}.serviceIds`,
        message: 'Name at least one service or mark it as default.',
      });
    }
    errors.push(
      ...duplicates(
        p.conditions,
        (x) => x.metric,
        (j) => `${path}.conditions[${j}].metric`,
      ),
    );
    p.conditions.forEach((x, j) => {
      if (x.regressionThreshold === undefined) return;
      const worse =
        x.operator === 'LT' || x.operator === 'LTE'
          ? x.regressionThreshold > x.threshold
          : x.regressionThreshold < x.threshold;
      if (!worse) {
        errors.push({
          path: `${path}.conditions[${j}].regressionThreshold`,
          message: `The regression threshold must be worse than the healthy threshold (${x.operator} ${x.threshold}).`,
        });
      }
    });
    if (p.recoveryTimeoutMinutes <= p.healthyWindowMinutes) {
      errors.push({
        path: `${path}.recoveryTimeoutMinutes`,
        message: 'The recovery timeout must be longer than the healthy window.',
      });
    }
  });
  const monitored = c.recoveryRequirements.P1.includes('MONITORING_HEALTHY');
  if (monitored && c.recoveryPolicies.length === 0 && c.services.length > 0) {
    warnings.push({
      path: 'recoveryPolicies',
      message: 'No recovery policies: MONITORING_HEALTHY is decided by a single health signal or a person.',
    });
  }

  if (c.jira === null) {
    warnings.push({
      path: 'jira',
      message: 'No Jira project mapping: response tasks cannot be created in Jira yet.',
    });
  }

  return errors.length > 0
    ? { valid: false, errors, warnings }
    : { valid: true, errors, warnings, config: c };
}
