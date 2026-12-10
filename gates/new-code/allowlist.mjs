// Allowlist parsing for check-new-code-tests.mjs.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ALLOWLIST_NAME = '.regression-gate-allowlist.json';
const ALLOWLIST_SCOPES = ['diff-coverage', 'test-mapping'];
// Machine-checkable exemption classes. confirm-allowlist.mjs is the
// single deterministic gate that proves every entry's category - entries
// never carry per-file proofs. Only categories with real allowlist items
// are declared - add one back together with its proof when needed.
export const ALLOWLIST_CATEGORIES = ['covered-elsewhere', 'entrypoint'];

export function allowlistMatches(target, entryPath) {
  return (
    entryPath === target ||
    (entryPath.endsWith('/') && target.startsWith(entryPath))
  );
}

export function allowlistEntryAppliesTo(entry, scope) {
  return entry.scope === undefined || entry.scope === scope;
}

// Returns { entries, errors }; errors are human-readable gate failures.
export function parseAllowlist(root, allowlistPath = null) {
  const file = allowlistPath ?? path.join(root, ALLOWLIST_NAME);
  if (!existsSync(file)) return { entries: [], errors: [] };
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { entries: [], errors: [`${ALLOWLIST_NAME}: invalid JSON`] };
  }
  if (!Array.isArray(data)) {
    return { entries: [], errors: [`${ALLOWLIST_NAME}: must be a JSON array`] };
  }
  const entries = [];
  const errors = [];
  data.forEach((item, index) => {
    const result = allowlistEntry(item, index);
    if ('error' in result) {
      errors.push(result.error);
      return;
    }
    entries.push(result.entry);
  });
  return { entries, errors };
}

function allowlistEntryError(index) {
  return `${ALLOWLIST_NAME}: entry ${index} needs non-empty "path", "reason", and "category"`;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isRecord(item) {
  return item !== null && typeof item === 'object';
}

function scopeError(scope, index) {
  if (scope === undefined || ALLOWLIST_SCOPES.includes(scope)) return null;
  return `${ALLOWLIST_NAME}: entry ${index} has invalid "scope" (expected "diff-coverage" or "test-mapping")`;
}

function categoryError(category, index) {
  if (ALLOWLIST_CATEGORIES.includes(category)) return null;
  return `${ALLOWLIST_NAME}: entry ${index} has invalid "category" (expected one of: ${ALLOWLIST_CATEGORIES.join(', ')})`;
}

function allowlistEntry(item, index) {
  if (!isRecord(item)) return { error: allowlistEntryError(index) };
  if (
    !isNonEmptyString(item.path) ||
    !isNonEmptyString(item.reason) ||
    !isNonEmptyString(item.category)
  ) {
    return { error: allowlistEntryError(index) };
  }
  const invalidScope = scopeError(item.scope, index);
  if (invalidScope !== null) return { error: invalidScope };
  const invalidCategory = categoryError(item.category, index);
  if (invalidCategory !== null) return { error: invalidCategory };

  const entryPath = item.path;
  const reason = item.reason;
  const entry = {
    path: entryPath.trim(),
    reason: reason.trim(),
    category: item.category,
  };
  if (item.scope !== undefined) entry.scope = item.scope;
  return { entry };
}
