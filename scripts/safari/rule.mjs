import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import baseline from "./baseline.json" with { type: "json" };

const require = createRequire(
  process.env.SAFARI_LINT_NODE_MODULES
    ? join(process.env.SAFARI_LINT_NODE_MODULES, "_")
    : import.meta.url,
);
const data = require("@mdn/browser-compat-data");

function unsupported(feature) {
  const support = feature?.__compat?.support.safari;
  if (!support) return false;
  return ![support]
    .flat()
    .some(
      ({
        version_added: version,
        prefix,
        flags,
        alternative_name,
        version_removed,
      }) => {
        if (
          prefix ||
          flags ||
          alternative_name ||
          version === false ||
          version === "preview"
        )
          return false;
        const [major, minor = 0] = String(version)
          .replace("≤", "")
          .split(".")
          .map(Number);
        return !(
          major > 16 ||
          (major === 16 && minor > 4) ||
          Number(version_removed) <= 16.4
        );
      },
    );
}

const globals = new Set();
const members = new Set();
const methods = new Map();
for (const group of [data.api, data.javascript.builtins]) {
  for (const [owner, feature] of Object.entries(group)) {
    if (unsupported(feature)) globals.add(owner);
    for (const [key, value] of Object.entries(feature)) {
      if (!unsupported(value)) continue;
      const name = key.replace(/_static$/, "");
      members.add(owner + "." + name);
      if (
        !key.endsWith("_static") &&
        name !== owner &&
        /^(checkVisibility|showPopover|hidePopover|togglePopover|requestClose|setHTMLUnsafe|getHTML|setHTML|moveBefore|toWellFormed|isWellFormed|difference|symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom|waitAsync|bytes|scrollIntoViewIfNeeded|transferToFixedLength)$/.test(
          name,
        )
      )
        methods.set(name, owner + "." + name);
    }
  }
}

function create(context) {
  const source = context.sourceCode;
  const text = (node) => source.getText(node);
  const remaining = baseline.filter(
    (item) => item.file === relative(".", context.filename),
  );
  function implies(test, target, truth) {
    if (test.type === "UnaryExpression" && test.operator === "!")
      return implies(test.argument, target, !truth);
    if (
      test.type === "LogicalExpression" &&
      test.operator === (truth ? "&&" : "||")
    )
      return (
        implies(test.left, target, truth) || implies(test.right, target, truth)
      );
    if (test.type !== "BinaryExpression")
      return truth && text(test) === text(target);
    const { left, right, operator } = test;
    if (operator === "in")
      return (
        truth &&
        target.type === "MemberExpression" &&
        left.value === target.property.name &&
        text(right) === text(target.object)
      );
    if (left.operator !== "typeof" || text(left.argument) !== text(target))
      return false;
    if (!["===", "!==", "==", "!="].includes(operator)) return false;
    return operator.startsWith("!") !== truth
      ? right.value === "function"
      : right.value === "undefined";
  }
  function guarded(node, target) {
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent;
      if (parent.type === "BlockStatement" || parent.type === "Program") {
        for (const previous of parent.body) {
          if (previous === child) break;
          if (previous?.type === "IfStatement" && !previous.alternate) {
            const branch = previous.consequent;
            const end =
              branch.type === "BlockStatement" ? branch.body.at(-1) : branch;
            if (
              end?.type === "ReturnStatement" &&
              implies(previous.test, target, false)
            )
              return true;
          }
        }
      }
      if (
        (parent.type === "ConditionalExpression" ||
          parent.type === "IfStatement") &&
        child !== parent.test &&
        implies(parent.test, target, child === parent.consequent)
      )
        return true;
      if (
        parent.type === "LogicalExpression" &&
        parent.right === child &&
        ["&&", "||"].includes(parent.operator) &&
        implies(parent.left, target, parent.operator === "&&")
      )
        return true;
    }
    return false;
  }
  function check(node) {
    const target = node.callee;
    if (
      node.optional &&
      node.parent?.parent?.type === "LogicalExpression" &&
      node.parent.parent.operator === "??" &&
      node.parent.parent.left === node.parent
    )
      return;
    let api;
    if (target.type === "Identifier" && globals.has(target.name))
      api = target.name;
    if (target.type === "MemberExpression") {
      const name = target.computed
        ? target.property.value
        : target.property.name;
      const owner = text(target.object).replace(
        /^(window|globalThis|self)\./,
        "",
      );
      const path = owner + "." + name;
      api = members.has(path) ? path : methods.get(name);
      if (["window", "globalThis", "self"].includes(owner) && globals.has(name))
        api = name;
    }
    if (!api || guarded(node, target)) return;
    const index = remaining.findIndex(
      (item) =>
        item.call === text(node) &&
        (!item.sha256 ||
          item.sha256 ===
            createHash("sha256").update(source.text).digest("hex")),
    );
    if (index >= 0) {
      remaining.splice(index, 1);
      return;
    }
    context.report({
      node,
      message:
        api +
        " is unavailable in Safari 16.4. Check support and provide a fallback.",
    });
  }
  return { CallExpression: check, NewExpression: check };
}
export default { meta: { name: "safari" }, rules: { compat: { create } } };
