const MESSAGE =
  'Icon size must not be a hard-coded number. Next to a text label, omit size so the icon inherits the label font-size (1em; lucide components take size="1em"). Otherwise use ICON_SIZE / ICON_DISPLAY_SIZE from @lobechat/const/iconSize.';

const isNumericLiteral = (node) =>
  node?.type === 'Literal' &&
  (typeof node.value === 'number' ||
    (typeof node.value === 'string' && /^\d+(?:\.\d+)?(?:px)?$/.test(node.value)));

const hasLiteralSize = (node) => {
  if (!node) return false;
  switch (node.type) {
    case 'Literal': {
      return isNumericLiteral(node);
    }
    case 'JSXExpressionContainer': {
      return hasLiteralSize(node.expression);
    }
    case 'ConditionalExpression': {
      return hasLiteralSize(node.consequent) || hasLiteralSize(node.alternate);
    }
    case 'LogicalExpression': {
      return hasLiteralSize(node.left) || hasLiteralSize(node.right);
    }
    case 'TSAsExpression':
    case 'TSSatisfiesExpression': {
      return hasLiteralSize(node.expression);
    }
    case 'ObjectExpression': {
      return node.properties.some(
        (prop) =>
          prop.type === 'Property' &&
          !prop.computed &&
          (prop.key.name ?? prop.key.value) === 'size' &&
          hasLiteralSize(prop.value),
      );
    }
    default: {
      return false;
    }
  }
};

const ICON_MODULES = [
  /^lucide-react(?:\/|$)/,
  /^@lobehub\/icons(?:\/|$)/,
  /^@lobehub\/ui\/(?:icons|brand)(?:\/|$)/,
  /^@icons-pack\/react-simple-icons(?:\/|$)/,
];
const isIconModule = (source) => ICON_MODULES.some((pattern) => pattern.test(source));
const isLobeUiModule = (source) => source === '@lobehub/ui' || source === '@lobehub/ui/base-ui';

const BOX_SIZED = new Set(['ActionIcon']);
const ICON_COMPONENTS = new Set([
  'FluentEmoji',
  'IconComponent',
  'IconRender',
  'TaskLabelDot',
  'TaskPriorityTag',
  'TaskStatusTag',
  'TaskVisibilityTag',
  'UploadIndicator',
  'UploadStatusIndicator',
]);
const SIZE_PROPS = new Set(['iconSize', 'size']);

const isIconLikeName = (name) =>
  !BOX_SIZED.has(name) &&
  (ICON_COMPONENTS.has(name) ||
    /(?:Icons?|Glyph|Logo|Logomark|Favicon)$/.test(name) ||
    (name.endsWith('Mark') && !name.endsWith('Watermark')));

const isIconFactoryName = (name) => /^(?:get|render)\w*Icon$|Icons$/.test(name);

const jsxBaseName = (name) => {
  if (name.type === 'JSXIdentifier') return name.name;
  if (name.type === 'JSXMemberExpression') return jsxBaseName(name.object);
  return undefined;
};

const functionName = (node) => {
  let current = node.parent;
  while (current?.type === 'CallExpression') current = current.parent;
  if (current?.type === 'VariableDeclarator' && current.id.type === 'Identifier') {
    return current.id.name;
  }
  if (node.type === 'FunctionDeclaration') return node.id?.name;
  return undefined;
};

const literalDefaults = (param) => {
  const target = param.type === 'TSParameterProperty' ? param.parameter : param;
  if (target.type === 'AssignmentPattern') {
    if (target.left.type === 'Identifier' && SIZE_PROPS.has(target.left.name)) {
      return isNumericLiteral(target.right) ? [target] : [];
    }
    return target.left.type === 'ObjectPattern' ? literalDefaults(target.left) : [];
  }
  if (target.type !== 'ObjectPattern') return [];
  return target.properties.filter(
    (prop) =>
      prop.type === 'Property' &&
      !prop.computed &&
      SIZE_PROPS.has(prop.key.name) &&
      prop.value.type === 'AssignmentPattern' &&
      isNumericLiteral(prop.value.right),
  );
};

const noLiteralSize = {
  create(context) {
    const iconNames = new Set();

    const checkDefaults = (node) => {
      const name = functionName(node);
      if (!name || !(isIconLikeName(name) || isIconFactoryName(name))) return;
      for (const param of node.params) {
        for (const reported of literalDefaults(param)) {
          context.report({ message: MESSAGE, node: reported });
        }
      }
    };

    return {
      ArrowFunctionExpression: checkDefaults,
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || !isIconFactoryName(node.callee.name)) return;
        for (const arg of node.arguments) {
          if (isNumericLiteral(arg)) context.report({ message: MESSAGE, node: arg });
        }
      },
      FunctionDeclaration: checkDefaults,
      FunctionExpression: checkDefaults,
      ImportDeclaration(node) {
        const source = node.source.value;
        const iconModule = isIconModule(source);
        const lobeUi = isLobeUiModule(source);
        if (!iconModule && !lobeUi) return;

        for (const specifier of node.specifiers) {
          if (iconModule) {
            iconNames.add(specifier.local.name);
            continue;
          }
          if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'Icon') {
            iconNames.add(specifier.local.name);
          }
        }
      },
      JSXOpeningElement(node) {
        const name = jsxBaseName(node.name);
        if (!name) return;
        const iconElement = iconNames.has(name) || isIconLikeName(name);

        for (const attr of node.attributes) {
          if (attr.type !== 'JSXAttribute' || !attr.value) continue;
          const prop = attr.name.name;
          const checked = prop === 'iconSize' || (prop === 'size' && iconElement);
          if (checked && hasLiteralSize(attr.value)) {
            context.report({ message: MESSAGE, node: attr });
          }
        }
      },
    };
  },
  meta: {
    docs: { description: 'Require icon sizes to come from tokens or the label font-size.' },
    type: 'suggestion',
  },
};

export default {
  meta: { name: 'icon-size' },
  rules: { 'no-literal-size': noLiteralSize },
};
