// Shared CLI plumbing for scripts/*.mjs gates: --flag <value> parsing and
// the import.meta.url entrypoint guard every gate script repeats.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  return value === undefined ? null : value;
}

export function invokedAsScript(moduleUrl) {
  return (
    process.argv[1] &&
    pathToFileURL(path.resolve(process.argv[1])).href === moduleUrl
  );
}
