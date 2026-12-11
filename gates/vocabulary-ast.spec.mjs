// Tests for gates/vocabulary-ast.mjs - run with
// `node --test gates/vocabulary-ast.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {
  clusterKey,
  collectDeclarations,
  keyMapKeySets,
} from './vocabulary-ast.mjs';

function sourceOf(code) {
  return ts.createSourceFile('fixture.ts', code, ts.ScriptTarget.Latest, true);
}

function declarationsOf(code) {
  return collectDeclarations(sourceOf(code), 'fixture.ts');
}

test('collects string-literal union type aliases', () => {
  const sites = declarationsOf("export type Kind = 'alpha' | 'beta';\n");
  assert.equal(sites.length, 1);
  assert.equal(sites[0].form, 'union');
  assert.equal(sites[0].name, 'Kind');
  assert.deepEqual(sites[0].values, ['alpha', 'beta']);
});

test('collects const arrays of string literals', () => {
  const sites = declarationsOf(
    "const LEVELS = ['junior', 'senior'] as const;\n",
  );
  assert.equal(sites.length, 1);
  assert.equal(sites[0].form, 'array');
  assert.equal(sites[0].name, 'LEVELS');
  assert.deepEqual(sites[0].values, ['junior', 'senior']);
});

test('collects zod enum calls', () => {
  const sites = declarationsOf("const Kind = z.enum(['a', 'b']);\n");
  assert.equal(sites.length, 1);
  assert.equal(sites[0].form, 'zod');
  assert.deepEqual(sites[0].values, ['a', 'b']);
});

test('unions containing non-literal members are ignored', () => {
  const sites = declarationsOf("export type Mixed = 'a' | string | number;\n");
  assert.equal(sites.length, 0);
});

test('single-member unions and short arrays are ignored', () => {
  assert.equal(declarationsOf("type One = 'a';\n").length, 0);
  assert.equal(declarationsOf("const ONE = ['a'];\n").length, 0);
});

test('clusterKey normalizes case and separators, sorted unique', () => {
  assert.equal(clusterKey(['B-eta', 'ALPHA', 'alpha', 'b eta']), 'alpha|beta');
});

test('keyMapKeySets reports object literals with three or more keys', () => {
  const sets = keyMapKeySets(
    sourceOf('const labels = { cancel: 1, retry: 2, save: 3 };\n'),
  );
  assert.equal(sets.length, 1);
  assert.equal(sets[0].key, clusterKey(['cancel', 'retry', 'save']));
});

test('keyMapKeySets ignores literals under three keys', () => {
  const sets = keyMapKeySets(sourceOf('const pair = { a: 1, b: 2 };\n'));
  assert.equal(sets.length, 0);
});
