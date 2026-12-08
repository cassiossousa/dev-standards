import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { git } from './new-code/check-new-code-tests.mjs';

function plusRangePart(header) {
  return header.split('+')[1]?.split(' ')[0] ?? null;
}

function validHunkRange(start, count) {
  return Number.isFinite(start) && Number.isFinite(count) && count > 0;
}

function hunkNewRange(header) {
  const plus = plusRangePart(header);
  if (plus === null) return null;
  const [startRaw, countRaw] = plus.split(',');
  const start = Number(startRaw);
  const count = Number(countRaw || '1');
  return validHunkRange(start, count) ? { start, count } : null;
}

function addHunkLines(changed, current, header) {
  const range = hunkNewRange(header);
  if (range === null) return;
  const lines = changed.get(current) ?? new Set();
  for (let n = range.start; n < range.start + range.count; n += 1) {
    lines.add(n);
  }
  changed.set(current, lines);
}

function trackFileHeader(line) {
  if (!line.startsWith('+++ ')) return null;
  const target = line.slice(4).trim();
  return target === '/dev/null' ? null : target.replace(/^b\//, '');
}

export function parseDiffLines(diffText) {
  const changed = new Map();
  let current = null;
  for (const line of diffText.split('\n')) {
    const headerTarget = trackFileHeader(line);
    if (headerTarget !== null || line.startsWith('+++ ')) {
      current = headerTarget;
      continue;
    }
    if (line.startsWith('@@') && current !== null) {
      addHunkLines(changed, current, line);
    }
  }
  return changed;
}

function untrackedChangedLines(root) {
  const out = git(['ls-files', '--others', '--exclude-standard'], root);
  const changed = new Map();
  for (const rel of out
    .split('\n')
    .map((line) => line.trim().replaceAll('\\', '/'))) {
    if (!rel || !/\.(?:ts|tsx|mjs|cjs|js)$/.test(rel)) continue;
    const abs = path.join(root, rel);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    const count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    changed.set(rel, new Set(Array.from({ length: count }, (_, i) => i + 1)));
  }
  return changed;
}

export function changedLineMap(root, base) {
  const changed = parseDiffLines(git(['diff', '-U0', base], root));
  for (const [rel, lines] of untrackedChangedLines(root)) {
    changed.set(rel, lines);
  }
  return changed;
}
