const color =
  /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\s*\(|(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d|(?:bg|text|border|ring|fill|stroke)-\[/i;
export default {
  rules: {
    "feature-policy": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          color: "Use semantic tokens for feature colors.",
          transport: "Use typed API adapters for transport.",
          boundary: "Shared layers cannot import feature modules.",
          money: "Use central minor-unit currency formatting.",
        },
      },
      create(context) {
        const filename = context.filename.replaceAll("\\", "/");
        const feature = filename.includes("/features/");
        const shared = /\/(design-system|layouts)\//.test(filename);
        const report = (node, messageId) => context.report({ node, messageId });
        return {
          Literal(node) {
            if (
              feature &&
              typeof node.value === "string" &&
              color.test(node.value)
            )
              report(node, "color");
          },
          TemplateElement(node) {
            if (feature && color.test(node.value.raw)) report(node, "color");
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
          JSXAttribute(node) {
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
