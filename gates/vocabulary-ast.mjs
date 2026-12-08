import ts from 'typescript';

// AST helpers for check-vocabulary.mjs: closed-vocabulary declaration forms
// (union types, string arrays, zod enums) and i18n key-map shape detection.

function lineOf(sourceFile, node) {
  return ts.getLineAndCharacterOfPosition(sourceFile, node.getStart()).line + 1;
}

function stringLiteralText(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : null;
}

function unwrapExpression(node) {
  let current = node;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function unionMemberText(member) {
  if (
    !ts.isLiteralTypeNode(member) ||
    member.literal.kind !== ts.SyntaxKind.StringLiteral
  ) {
    return null;
  }
  return member.literal.text;
}

function unionLiteralSet(typeNode) {
  if (!typeNode || !ts.isUnionTypeNode(typeNode)) return null;
  const values = [];
  for (const member of typeNode.types) {
    const text = unionMemberText(member);
    if (text === null) return null;
    values.push(text);
  }
  return values.length >= 2 ? values : null;
}

function stringListValues(elements) {
  const values = [];
  for (const element of elements) {
    const text = stringLiteralText(element);
    if (text === null) return null;
    values.push(text);
  }
  return values.length >= 2 ? values : null;
}

function stringArrayLiteralValues(node) {
  const expr = node ? unwrapExpression(node) : undefined;
  if (!expr || !ts.isArrayLiteralExpression(expr)) return null;
  return stringListValues(expr.elements);
}

function zodEnumSet(callExpr) {
  const callee = callExpr.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'enum' ||
    callee.expression.getText() !== 'z'
  ) {
    return null;
  }
  const arg = callExpr.arguments[0];
  return arg ? stringArrayLiteralValues(arg) : null;
}

function isUnionTypedMember(node) {
  return (
    (ts.isPropertySignature(node) || ts.isPropertyAssignment(node)) &&
    node.type !== undefined &&
    ts.isUnionTypeNode(node.type)
  );
}

export function collectDeclarations(sourceFile, relPath) {
  const sites = [];
  const pushSite = (form, name, node, values) => {
    sites.push({
      form,
      name,
      line: lineOf(sourceFile, node),
      values,
      relPath,
    });
  };
  const visitTypeAlias = (node) => {
    const values = unionLiteralSet(node.type);
    if (values) pushSite('union', node.name.text, node, values);
  };
  const visitUnionMember = (node) => {
    const values = unionLiteralSet(node.type);
    if (values) pushSite('union', node.name.getText(sourceFile), node, values);
  };
  const visitVariable = (node) => {
    if (!node.initializer || !ts.isIdentifier(node.name)) return;
    const values = stringArrayLiteralValues(node.initializer);
    if (values) pushSite('array', node.name.text, node, values);
  };
  const visitCall = (node) => {
    const values = zodEnumSet(node);
    if (values) pushSite('zod', 'z.enum', node, values);
  };
  const visit = (node) => {
    if (ts.isTypeAliasDeclaration(node)) visitTypeAlias(node);
    if (isUnionTypedMember(node)) visitUnionMember(node);
    if (ts.isVariableDeclaration(node)) visitVariable(node);
    if (ts.isCallExpression(node)) visitCall(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
}

function normalizeLiteral(value) {
  return value.toLowerCase().replace(/[-_\s]/g, '');
}

export function clusterKey(values) {
  return [...new Set(values.map(normalizeLiteral))].toSorted().join('|');
}

export function keyMapKeySets(sourceFile) {
  const sets = [];
  const visit = (node) => {
    let members = null;
    if (ts.isTypeLiteralNode(node)) {
      members = node.members.filter(ts.isPropertySignature);
    } else if (ts.isObjectLiteralExpression(node)) {
      members = node.properties.filter(
        (p) =>
          ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p),
      );
    }
    if (members && members.length >= 3) {
      const keys = members
        .map((m) => {
          const name = m.name;
          if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
            return name.text;
          }
          return null;
        })
        .filter((k) => k !== null);
      if (keys.length === members.length) {
        sets.push({ key: clusterKey(keys), line: lineOf(sourceFile, node) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sets;
}
