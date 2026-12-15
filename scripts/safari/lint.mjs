import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import baseline from "./baseline.json" with { type: "json" };

const roots = [];
const paths = { "@/*": ["apps/app/src/*"] };
function manifests(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const file = join(dir, name, "package.json");
    return existsSync(file)
      ? [[dirname(file), JSON.parse(readFileSync(file, "utf8"))]]
      : [];
  });
}
for (const [dir, pkg] of manifests("packages")) {
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    const source = value.browser
      ? pkg.exports["./browser"]?.source
      : value.source;
    if (source) paths[pkg.name + key.slice(1)] = [join(dir, source)];
  }
}
const excluded =
  /(^|\/)(__tests__|tests?|fixtures|stories|scripts|node_modules|dist)\/|\.(test|spec|stories|d)\.[cm]?[jt]sx?$/;
if (existsSync("apps/app/src"))
  roots.push(
    ...ts.sys
      .readDirectory("apps/app/src", [".ts", ".tsx", ".js", ".jsx"])
      .filter((file) => !excluded.test(file)),
  );
const options = {
  allowJs: true,
  paths,
  baseUrl: process.cwd(),
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};
const pluginOptions = new Map();
for (const [dir, pkg] of manifests("plugins")) {
  if (!pkg.bb?.app) continue;
  roots.push(join(dir, pkg.bb.app));
  const config = join(dir, "tsconfig.json");
  if (!existsSync(config)) continue;
  const { config: settings, error } = ts.readConfigFile(
    config,
    ts.sys.readFile,
  );
  if (error)
    throw Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  const local = settings.compilerOptions?.paths ?? {};
  const aliases = Object.entries(local).map(([key, targets]) => [
    key,
    targets.map((target) => join(dir, target)),
  ]);
  pluginOptions.set(dir, {
    ...options,
    paths: { ...paths, ...Object.fromEntries(aliases) },
  });
}
const sources = new Set(roots);
for (const file of sources) {
  const ast = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  function include(specifier) {
    if (!specifier || !ts.isStringLiteral(specifier)) return;
    const name = specifier.text;
    if (!name.startsWith(".") && !name.startsWith("@")) return;
    const resolved = ts.resolveModuleName(
      name,
      join(process.cwd(), file),
      pluginOptions.get(file.split("/").slice(0, 2).join("/")) ?? options,
      ts.sys,
    ).resolvedModule;
    if (!resolved) return;
    const path = relative(".", resolved.resolvedFileName);
    if (
      !excluded.test(path) &&
      /^(apps\/app\/src|plugins|packages)\//.test(path)
    )
      sources.add(path);
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings ?? node.exportClause;
      if (
        node.isTypeOnly ||
        clause?.isTypeOnly ||
        (!clause?.name &&
          bindings?.elements?.length &&
          bindings.elements.every((item) => item.isTypeOnly))
      )
        return;
      include(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      include(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(ast);
}
const files = [...sources];
console.log("Checking", files.length, "browser sources");
if (!files.length) throw Error("No browser sources found");
const dir = import.meta.dirname;
const result = spawnSync(
  join(dir, "../../node_modules/.bin/oxlint"),
  ["-c", join(dir, "oxlint.json"), ...files],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (result.status === 0) {
  for (const { file, sha256 } of baseline) {
    if (
      sha256 &&
      (!existsSync(file) ||
        createHash("sha256").update(readFileSync(file)).digest("hex") !==
          sha256)
    ) {
      console.warn(
        `Inactive Safari waiver: ${file}. Remove it once the fix reaches the branch base.`,
      );
    }
  }
}
