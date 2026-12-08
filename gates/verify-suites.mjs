import { gateConfig } from './gate-config.mjs';

// Verify suite step lists are repo data: consumers declare them in
// standards.config.json -> gateConfig.verify.suites as { suiteName: [...] }.
// Each entry is either a string token 'name' / 'name|arg|arg...' (a literal
// `--` forwards flags to the package script using npm's convention) or an
// object { name, args?, dependsOn? } for steps that must wait on others.
// dependsOn entries name sibling steps; they resolve to that step's id.
// Unconfigured repos get empty suites - verify-all reports unknown suite.

function parseStep(entry) {
  if (typeof entry === 'string') {
    const [name, ...args] = entry.split('|');
    return { name, args, dependsOn: [] };
  }
  if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
    return {
      name: entry.name,
      args: Array.isArray(entry.args)
        ? entry.args.filter((a) => typeof a === 'string')
        : [],
      dependsOn: Array.isArray(entry.dependsOn)
        ? entry.dependsOn.filter((d) => typeof d === 'string')
        : [],
    };
  }
  return null;
}

export function parseSteps(list) {
  const steps = list
    .map(parseStep)
    .filter((step) => step !== null && step.name !== '')
    .map((step) => ({ ...step, id: `${step.name}|${step.args.join('|')}` }));
  const idByName = new Map(steps.map((step) => [step.name, step.id]));
  return steps.map((step) => {
    const dependsOn = step.dependsOn.map((dep) => idByName.get(dep) ?? dep);
    return dependsOn.length > 0 ? { ...step, dependsOn } : step;
  });
}

const configured = gateConfig().verify?.suites;
const suiteEntries =
  configured && typeof configured === 'object' ? configured : {};

export const VERIFY_SUITES = Object.fromEntries(
  Object.entries(suiteEntries).map(([name, list]) => [
    name,
    parseSteps(Array.isArray(list) ? list : []),
  ]),
);

export const VERIFY_ALL_STEPS = VERIFY_SUITES.all ?? [];
export const VERIFY_PUSH_STEPS = VERIFY_SUITES.push ?? [];
export const VERIFY_AGENT_STEPS = VERIFY_SUITES.agent ?? [];

export function stepLabel(step) {
  return step.args.length > 0
    ? `npm run ${step.name} ${step.args.join(' ')}`
    : `npm run ${step.name}`;
}
