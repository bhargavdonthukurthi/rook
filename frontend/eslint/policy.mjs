const color =
  /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\s*\(|(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d|(?:bg|text|border|ring|fill|stroke)-\[/i;

/**
 * Ratchet allowlist (docs/design-standard.md sections 6-7): folder names under src/features whose
 * code has been migrated to the design standard. Listed folders ALSO get the strict rules below.
 * Add a folder only once it is clean and never remove one. Migrated: clients, projects, billing, team, organizations, employees, employee-finance, payroll, timesheets.
 */
export const STRICT_FEATURE_DIRS = [
  "clients",
  "projects",
  "billing",
  "team",
  "organizations",
  "employees",
  "employee-finance",
  "payroll",
  "timesheets",
  "dashboard",
  "letters",
  "stamper",
  "price-book",
  "customer-accounts",
  "inventory",
  "goods-ledger",
  "sales",
  "reports",
  "exports",
  // A sub-folder of the (not yet strict) documents feature: the template gallery and editor.
  "documents/templates",
];

const rawElements = new Set(["button", "input", "select", "textarea", "table"]);
const classFunctions = new Set(["cn", "clsx", "cva", "twMerge", "classNames"]);
// Strict class patterns. Tailwind variants (hover:, md:) are allowed in front of the utility.
const arbitraryType = /(?<![\w-])text-\[\s*\d*\.?\d+(?:px|rem|em)\s*\]/;
// Radius, elevation and z-index come from tokens; *-none stays allowed.
const shapeUtility =
  /(?<![\w-])(?:(?:rounded|shadow)-(?!none(?![\w-]))[\w./[\]()%-]+|z-(?!index)[\w./[\]()-]+)(?![\w-])/;
const bareShapeUtility = /(?<![\w-])(?:rounded|shadow)(?![\w-])/;
const variableColor =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|outline|divide|decoration|accent|caret|from|via|to)-\(--/;
// bg-primary / bg-muted resolve to TEXT colours; use bg-brand-subtle / bg-surface-muted instead.
const legacyBackground =
  /(?<![\w-])(?:bg|border)-(?:primary|muted)(?:\/\d+)?(?![\w-])/;

export default {
  rules: {
    "feature-policy": {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: {
              strictFeatureDirs: { type: "array", items: { type: "string" } },
            },
            additionalProperties: false,
          },
        ],
        messages: {
          color: "Use semantic tokens for feature colors.",
          transport: "Use typed API adapters for transport.",
          boundary: "Shared layers cannot import feature modules.",
          money: "Use central minor-unit currency formatting.",
          rawElement:
            "Use the shared design-system component instead of a raw <{{element}}>.",
          arbitraryType:
            "Use a design-system type token instead of an arbitrary text size.",
          shape:
            "Radius, shadow and z-index come from design tokens; do not set rounded-*, shadow-* or z-* utilities in features.",
          variableColor:
            "Use semantic color utilities instead of variable-colour utilities such as bg-(--x).",
          legacyBackground:
            "bg-primary/bg-muted/border-primary resolve to text colours; use bg-brand-subtle, bg-surface-muted or border-border.",
          localeDate:
            "Use DateText/formatDate (dates) or formatNumber/formatMoney instead of toLocale*String.",
          toFixed:
            "Do not use toFixed; use formatNumber, formatHours, formatFileSize or formatMoney.",
          roleDialog: 'Use the shared Dialog instead of role="dialog" markup.',
          directPageHeader:
            "Use ListPage, DetailPage, RecordPage, DashboardPage, or FormPage from layouts instead of PageHeader directly in features.",
          listHeaderLayout:
            "Pass ListHeader directly to ListPage's filters slot; never wrap it in a flex container or pair it with a duplicate search Input.",
        },
      },
      create(context) {
        const filename = context.filename.replaceAll("\\", "/");
        const feature = filename.includes("/features/");
        const shared = /\/(design-system|layouts)\//.test(filename);
        const strictDirs =
          context.options[0]?.strictFeatureDirs ?? STRICT_FEATURE_DIRS;
        const strict =
          feature &&
          strictDirs.some((dir) => filename.includes(`/features/${dir}/`));
        const report = (node, messageId, data) =>
          context.report({ node, messageId, data });
        const jsxTagName = (opening) =>
          opening?.name?.type === "JSXIdentifier" ? opening.name.name : null;
        const staticClassValue = (opening) => {
          const attr = opening?.attributes?.find(
            (a) =>
              a.type === "JSXAttribute" &&
              (a.name.name === "className" || a.name.name === "class"),
          );
          return attr?.value?.type === "Literal" &&
            typeof attr.value.value === "string"
            ? attr.value.value
            : "";
        };
        const inClassContext = (node) =>
          context.sourceCode
            .getAncestors(node)
            .some(
              (ancestor) =>
                (ancestor.type === "JSXAttribute" &&
                  (ancestor.name.name === "className" ||
                    ancestor.name.name === "class")) ||
                (ancestor.type === "CallExpression" &&
                  ancestor.callee.type === "Identifier" &&
                  classFunctions.has(ancestor.callee.name)),
            );
        const checkStrictClasses = (node, text) => {
          if (arbitraryType.test(text)) report(node, "arbitraryType");
          if (
            shapeUtility.test(text) ||
            (bareShapeUtility.test(text) && inClassContext(node))
          )
            report(node, "shape");
          if (variableColor.test(text)) report(node, "variableColor");
          if (legacyBackground.test(text)) report(node, "legacyBackground");
        };
        return {
          Literal(node) {
            if (typeof node.value !== "string") return;
            if (feature && color.test(node.value)) report(node, "color");
            if (strict) checkStrictClasses(node, node.value);
          },
          TemplateElement(node) {
            if (feature && color.test(node.value.raw)) report(node, "color");
            if (strict) checkStrictClasses(node, node.value.raw);
          },
          ImportDeclaration(node) {
            const source = String(node.source.value);
            if (shared && source.includes("features/"))
              report(node, "boundary");
            if (
              feature &&
              /^(axios|ky|superagent|node-fetch)(\/|$)/.test(source)
            )
              report(node, "transport");
            if (
              strict &&
              /(?:^|\/)layouts(?:\/page-templates(?:\.tsx?)?)?$/.test(source)
            ) {
              for (const spec of node.specifiers) {
                if (
                  spec.type === "ImportSpecifier" &&
                  spec.imported.name === "PageHeader"
                )
                  report(spec, "directPageHeader");
              }
            }
          },
          CallExpression(node) {
            if (!feature) return;
            const callee = node.callee;
            if (
              callee.type === "Identifier" &&
              ["fetch", "XMLHttpRequest", "WebSocket"].includes(callee.name)
            )
              report(node, "transport");
            if (
              callee.type === "MemberExpression" &&
              callee.property.type === "Identifier"
            ) {
              if (["fetch", "sendBeacon"].includes(callee.property.name))
                report(node, "transport");
              if (
                callee.property.name === "toFixed" &&
                node.arguments[0]?.value === 2
              )
                report(node, "money");
              else if (strict && callee.property.name === "toFixed")
                report(node, "toFixed");
              if (
                strict &&
                [
                  "toLocaleDateString",
                  "toLocaleTimeString",
                  "toLocaleString",
                ].includes(callee.property.name)
              )
                report(node, "localeDate");
            }
          },
          NewExpression(node) {
            if (
              feature &&
              node.callee.type === "Identifier" &&
              ["XMLHttpRequest", "WebSocket"].includes(node.callee.name)
            )
              report(node, "transport");
          },
          JSXOpeningElement(node) {
            if (
              strict &&
              node.name.type === "JSXIdentifier" &&
              rawElements.has(node.name.name)
            )
              report(node, "rawElement", { element: node.name.name });
            if (
              strict &&
              node.name.type === "JSXIdentifier" &&
              node.name.name === "PageHeader"
            )
              report(node, "directPageHeader");
          },
          JSXElement(node) {
            if (!strict) return;
            const childTags = node.children
              .filter((child) => child.type === "JSXElement")
              .map((child) => ({
                node: child,
                tag: jsxTagName(child.openingElement),
              }));
            const listHeaders = childTags.filter((c) => c.tag === "ListHeader");
            if (listHeaders.length === 0) return;
            const hasSiblingInput = childTags.some((c) => c.tag === "Input");
            const parentClass = staticClassValue(node.openingElement);
            const inFlexContainer = /(?:^|\s)(?:[\w-]+:)*(?:inline-)?flex(?:\s|$)/.test(
              parentClass,
            );
            if (hasSiblingInput || inFlexContainer) {
              for (const lh of listHeaders) report(lh.node, "listHeaderLayout");
            }
          },
          JSXAttribute(node) {
            if (
              strict &&
              node.name.name === "role" &&
              node.value?.type === "Literal" &&
              (node.value.value === "dialog" ||
                node.value.value === "alertdialog")
            )
              report(node, "roleDialog");
            if (
              feature &&
              node.name.name === "style" &&
              node.value?.type === "JSXExpressionContainer" &&
              node.value.expression.type === "ObjectExpression" &&
              node.value.expression.properties.some(
                (prop) =>
                  prop.key &&
                  /^(color|background|backgroundColor|borderColor|fill|stroke)$/.test(
                    prop.key.name,
                  ),
              )
            )
              report(node, "color");
          },
        };
      },
    },
  },
};
