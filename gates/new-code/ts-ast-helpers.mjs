// TypeScript AST helpers for check-new-code-tests.mjs.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

export function scriptKindFor(file) {
  if (file.endsWith('.tsx') || file.endsWith('.jsx')) {
    return ts.ScriptKind.TSX;
  }
  if (file.endsWith('.ts')) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

// A barrel is a module whose every top-level statement is an import or an
// export declaration - no runtime code of its own to test.
export function isPureReexportBarrel(absPath) {
  const sourceFile = ts.createSourceFile(
    absPath,
    readFileSync(absPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(absPath),
  );
  if (sourceFile.statements.length === 0) return false;
  return sourceFile.statements.every(
    (statement) =>
      ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement),
  );
}

function isTypeOnlyStatement(statement) {
  if (
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement)
  ) {
    return true;
  }
  if (ts.isImportDeclaration(statement)) {
    return statement.importClause?.isTypeOnly === true;
  }
  return ts.isExportDeclaration(statement) && statement.isTypeOnly === true;
}

// A type-only module has no runtime statements - interfaces, type aliases,
// and import/export type declarations only. Nothing executes, so no spec
// can cover it; consumed exclusively through `import type` edges.
export function isPureTypeModule(absPath) {
  const sourceFile = ts.createSourceFile(
    absPath,
    readFileSync(absPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(absPath),
  );
  return sourceFile.statements.every(isTypeOnlyStatement);
}
