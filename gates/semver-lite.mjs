// Minimal npm-semver subset for gate proofs - dependency-free by design
// (dev-standards gates carry no runtime deps). Supports the range syntax
// actually used in consumer manifests: exact versions, ^, ~, >=, <=, >, <,
// =, x/* wildcards, partial versions, and || unions. Hyphen ranges,
// prerelease tags, and exotic comparators parse as non-matching - a proof
// that needs them must say so explicitly rather than silently pass.

function parseVersion(text) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text.trim());
  if (!match) return null;
  return [
    Number(match[1]),
    match[2] === undefined ? 0 : Number(match[2]),
    match[3] === undefined ? 0 : Number(match[3]),
  ];
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

const WILDCARD = /^[x*]$/i;

// Expand one comparator's version text into {op, base:[M,m,p], precision}.
// precision = number of version components the text pinned (1|2|3).
function parseComparator(text) {
  const match = /^(>=|<=|>|<|\^|~|=)?\s*(.+)$/.exec(text.trim());
  if (!match) return null;
  const op = match[1] ?? '=';
  let ver = match[2].trim();
  if (WILDCARD.test(ver)) return { op: 'any', base: [0, 0, 0], precision: 0 };
  // x-ranges: 1.x, 1.2.x
  const xMatch = /^(\d+)(?:\.(\d+))?\.[x*]$/i.exec(ver);
  if (xMatch) {
    return {
      op,
      base: [
        Number(xMatch[1]),
        xMatch[2] === undefined ? 0 : Number(xMatch[2]),
        0,
      ],
      precision: xMatch[2] === undefined ? 1 : 2,
    };
  }
  const parts = ver.split('.');
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : null));
  if (nums.some((n) => n === null)) return null;
  const precision = nums.length;
  const base = [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
  return { op, base, precision };
}

// Turn a parsed comparator into concrete >= / < bounds. Returns null for
// comparators this module cannot model (bare '*' handled as 'any').
function boundsFor(comp) {
  const [maj, min, pat] = comp.base;
  switch (comp.op) {
    case 'any':
      return { lower: null, upper: null };
    case '>=':
      return { lower: comp.base, upper: null };
    case '<=':
      return { lower: null, upper: bump(comp.base, comp.precision, 'up') };
    case '>':
      return { lower: bump(comp.base, comp.precision, 'up'), upper: null };
    case '<':
      return { lower: null, upper: comp.base };
    case '=':
      if (comp.precision === 0) return { lower: null, upper: null };
      if (comp.precision === 3) {
        return { lower: comp.base, upper: bump(comp.base, 3, 'up') };
      }
      // Partial exact ('1', '1.2') is an x-range.
      return {
        lower: comp.base,
        upper: bump(comp.base, comp.precision, 'up'),
      };
    case '^': {
      const upper =
        maj > 0 ? [maj + 1, 0, 0] : min > 0 ? [0, min + 1, 0] : [0, 0, pat + 1];
      return { lower: comp.base, upper };
    }
    case '~': {
      const upper = comp.precision <= 1 ? [maj + 1, 0, 0] : [maj, min + 1, 0];
      return { lower: comp.base, upper };
    }
    default:
      return null;
  }
}

// Upper bound for partial versions / exclusive ops: precision 1 bumps the
// major, precision 2 bumps the minor, precision 3 bumps the patch.
function bump(base, precision, _dir) {
  const next = [...base];
  if (precision <= 1) return [base[0] + 1, 0, 0];
  if (precision === 2) return [base[0], base[1] + 1, 0];
  return [base[0], base[1], base[2] + 1];
}

function branchBounds(branch) {
  const comparators = branch.trim().split(/\s+/).filter(Boolean);
  let lower = null;
  let upper = null;
  for (const text of comparators) {
    const comp = parseComparator(text);
    if (comp === null) return null;
    const bounds = boundsFor(comp);
    if (bounds === null) return null;
    if (
      bounds.lower !== null &&
      (lower === null || compare(bounds.lower, lower) > 0)
    ) {
      lower = bounds.lower;
    }
    if (
      bounds.upper !== null &&
      (upper === null || compare(bounds.upper, upper) < 0)
    ) {
      upper = bounds.upper;
    }
  }
  return { lower, upper };
}

// True when `version` (any "M.m.p" string) satisfies `range`.
// Unparseable ranges match nothing - proofs must not silently pass.
export function versionSatisfies(version, range) {
  const v = parseVersion(version);
  if (v === null || typeof range !== 'string') return false;
  const text = range.trim();
  if (text === '' || WILDCARD.test(text)) return true;
  return text.split('||').some((branch) => {
    const bounds = branchBounds(branch);
    if (bounds === null) return false;
    if (bounds.lower !== null && compare(v, bounds.lower) < 0) return false;
    if (bounds.upper !== null && compare(v, bounds.upper) >= 0) return false;
    return true;
  });
}

// Lower-bound candidate versions implied by a range - used to probe whether
// two declared ranges can ever be satisfied by one version.
export function rangeCandidates(range, resolvedVersions = []) {
  const candidates = new Set(['0.0.0', ...resolvedVersions]);
  if (typeof range !== 'string') return [...candidates];
  for (const branch of range.trim().split('||')) {
    for (const text of branch.trim().split(/\s+/).filter(Boolean)) {
      const comp = parseComparator(text);
      if (comp !== null && comp.op !== 'any') {
        candidates.add(comp.base.join('.'));
        // '>' is exclusive - probe just above the bound too.
        if (comp.op === '>') {
          candidates.add(bump(comp.base, comp.precision, 'up').join('.'));
        }
      }
    }
  }
  return [...candidates];
}

// True when NO single version can satisfy every declared range - i.e. the
// workspaces' requirements are mutually exclusive and duplication is forced.
// Candidate probing is a heuristic: it covers resolved versions plus every
// comparator bound, which decides all disjoint cases seen in practice
// (exact pins, ^/~ majors, >= chains).
export function rangesAreMutuallyExclusive(ranges, resolvedVersions = []) {
  const candidates = new Set();
  for (const range of ranges) {
    for (const c of rangeCandidates(range, resolvedVersions)) candidates.add(c);
  }
  for (const candidate of candidates) {
    if (ranges.every((range) => versionSatisfies(candidate, range))) {
      return false;
    }
  }
  return true;
}

// True when some resolved version satisfies NO declared range - a transitive
// or nested copy npm could not hoist into the shared slot.
export function hasUnsatisfiableResolvedVersion(ranges, resolvedVersions) {
  return resolvedVersions.some(
    (version) => !ranges.some((range) => versionSatisfies(version, range)),
  );
}
