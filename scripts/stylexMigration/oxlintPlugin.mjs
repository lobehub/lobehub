import core from '@lobehub/oxlint-config/plugins/eslint-core';

const CLASS_JOINERS = new Set(['clsx', 'cn', 'cx']);

const isClassAttribute = (name) =>
  name === 'className' || name === 'classNames' || name.endsWith('ClassName');

/**
 * A stylex.create entry is an opaque object, not a class name: passed to className
 * (directly, through cx or a template string) it renders nothing, and neither the
 * type checker nor the compiler says so. Spread stylex.props(...) or sx(...), or
 * read stylex.props(...).className.
 */
const noStylexObjectClassName = {
  create(context) {
    const namespaces = new Set();
    const createNames = new Set();
    const styleObjects = new Set();

    const isCreate = (callee) =>
      (callee.type === 'MemberExpression' &&
        callee.object.type === 'Identifier' &&
        namespaces.has(callee.object.name) &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'create') ||
      (callee.type === 'Identifier' && createNames.has(callee.name));

    const visit = (node) => {
      if (!node) return;
      switch (node.type) {
        case 'MemberExpression': {
          if (node.object.type === 'Identifier' && styleObjects.has(node.object.name))
            context.report({ messageId: 'object', node });
          return;
        }
        case 'ConditionalExpression': {
          visit(node.consequent);
          visit(node.alternate);
          return;
        }
        case 'LogicalExpression': {
          visit(node.left);
          visit(node.right);
          return;
        }
        case 'TemplateLiteral': {
          for (const expression of node.expressions) visit(expression);
          return;
        }
        case 'BinaryExpression': {
          visit(node.left);
          visit(node.right);
          return;
        }
        case 'CallExpression': {
          if (node.callee.type === 'Identifier' && CLASS_JOINERS.has(node.callee.name))
            for (const argument of node.arguments) visit(argument);
          return;
        }
        case 'ObjectExpression': {
          for (const property of node.properties)
            if (property.type === 'Property') visit(property.value);
          return;
        }
        default:
      }
    };

    return {
      ImportDeclaration(node) {
        if (node.source.value !== '@stylexjs/stylex') return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') {
            const imported = specifier.imported.name ?? specifier.imported.value;
            if (imported === 'create') createNames.add(specifier.local.name);
          } else namespaces.add(specifier.local.name);
        }
      },
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || !isClassAttribute(node.name.name)) return;
        if (node.value?.type === 'JSXExpressionContainer') visit(node.value.expression);
      },
      VariableDeclarator(node) {
        if (
          node.id.type === 'Identifier' &&
          node.init?.type === 'CallExpression' &&
          isCreate(node.init.callee)
        )
          styleObjects.add(node.id.name);
      },
    };
  },
  meta: {
    messages: {
      object:
        'A stylex.create entry is not a class name. Spread {...stylex.props(...)} / {...sx(...)} or use stylex.props(...).className.',
    },
    schema: [],
    type: 'problem',
  },
};

/**
 * Oxlint loads a plugin file once, so the bundled eslint-core plugin cannot be
 * registered a second time. This local plugin re-exports ESLint's
 * no-restricted-imports under its own name: the src/** blocks already configure
 * eslint-core/no-restricted-imports, and a later block would replace those
 * options rather than add to them.
 */
export default {
  meta: { name: 'stylex-migration' },
  rules: {
    'no-emotion-styles': core.rules['no-restricted-imports'],
    'no-plain-css': core.rules['no-restricted-imports'],
    'no-stylex-object-classname': noStylexObjectClassName,
  },
};
