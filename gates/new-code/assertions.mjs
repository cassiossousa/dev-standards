// AST helpers that prove a spec file contains a real assertion.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { scriptKindFor } from './ts-ast-helpers.mjs';

// Callees that prove a test asserts something: jest/vitest `expect`,
// node:assert default/strict object, and the named assert/strict imports
// node:test specs destructure (strictEqual, deepStrictEqual, ...).
const ASSERT_CALLEES = new Set([
  'expect',
  'assert',
  'strictEqual',
  'deepStrictEqual',
  'notStrictEqual',
  'notDeepStrictEqual',
  'ok',
  'fail',
  'ifError',
  'match',
  'doesNotMatch',
  'throws',
  'doesNotThrow',
  'rejects',
  'doesNotReject',
]);

// Unwrap parens/as/satisfies plus property-access and call wrappers to find
// the root identifier of a callee: `expect(x).toBe(y)` -> `expect`,
// `assert.strictEqual(a, b)` -> `assert`, `it.each(c)(n, f)` -> `it`.
function isTransparentWrapper(node) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

function isAccessWrapper(node) {
  return ts.isPropertyAccessExpression(node) || ts.isCallExpression(node);
}

function calleeRootName(expression) {
  let node = expression;
  for (;;) {
    if (isTransparentWrapper(node) || isAccessWrapper(node)) {
      node = node.expression;
    } else {
      break;
    }
  }
  return ts.isIdentifier(node) ? node.text : null;
}

function isFunctionCallback(node) {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function containsAssertionCall(node) {
  let found = false;
  const visit = (current) => {
    if (found) return;
    if (ts.isCallExpression(current)) {
      const root = calleeRootName(current.expression);
      if (root !== null && ASSERT_CALLEES.has(root)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function isAssertionTestCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const root = calleeRootName(node.expression);
  if (root !== 'test' && root !== 'it') return false;
  const callback = node.arguments.find(isFunctionCallback);
  return callback !== undefined && containsAssertionCall(callback);
}

// True when the file has at least one `test(`/`it(` call whose callback
// body performs a real assertion. `test('x', () => {})` does NOT count.
export function fileHasRealAssertion(absPath) {
  const sourceFile = ts.createSourceFile(
    absPath,
    readFileSync(absPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(absPath),
  );
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (isAssertionTestCall(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}
