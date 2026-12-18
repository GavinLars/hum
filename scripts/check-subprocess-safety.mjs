import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const WORKSPACE_ROOTS = ["apps", "packages"];
const ALLOWED_CHILD_PROCESS_PREFIX = path.join("packages", "media-streamer", "src");
const ALLOWED_IMPORTS = new Set(["spawn", "spawnSync"]);

async function collectSourceFiles(dirPath) {
  const files = [];
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return files;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(fullPath)));
    } else if (entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function getLine(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function hasExplicitShellFalse(optionsArg) {
  if (!optionsArg || !ts.isObjectLiteralExpression(optionsArg)) {
    return false;
  }
  for (const prop of optionsArg.properties) {
    if (!ts.isPropertyAssignment(prop)) {
      continue;
    }
    const name =
      ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
    if (name === "shell") {
      return prop.initializer.kind === ts.SyntaxKind.FalseKeyword;
    }
  }
  return false;
}

function inspectFile(filePath, content, errors) {
  const normalizedRel = path.relative(process.cwd(), filePath);
  const inAllowedPackage =
    normalizedRel === ALLOWED_CHILD_PROCESS_PREFIX ||
    normalizedRel.startsWith(`${ALLOWED_CHILD_PROCESS_PREFIX}${path.sep}`);

  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
  const spawnLocalNames = new Set();

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      if (specifier === "child_process" || specifier === "node:child_process") {
        const line = getLine(sourceFile, node);
        if (specifier === "child_process") {
          errors.push(
            `${normalizedRel}:${line}: use "node:child_process" instead of "child_process"`,
          );
        }
        if (!inAllowedPackage) {
          errors.push(
            `${normalizedRel}:${line}: importing "${specifier}" is only permitted in ${ALLOWED_CHILD_PROCESS_PREFIX}`,
          );
        }

        const clause = node.importClause;
        if (!clause || clause.name || !clause.namedBindings) {
          errors.push(
            `${normalizedRel}:${line}: default/side-effect child_process imports are forbidden; import only { spawn } or { spawnSync }`,
          );
        } else if (ts.isNamespaceImport(clause.namedBindings)) {
          errors.push(
            `${normalizedRel}:${line}: namespace import of child_process is forbidden; import only { spawn } or { spawnSync }`,
          );
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            const importedName = element.propertyName
              ? element.propertyName.text
              : element.name.text;
            if (!ALLOWED_IMPORTS.has(importedName)) {
              errors.push(
                `${normalizedRel}:${line}: forbidden child_process import "${importedName}" (only spawn/spawnSync allowed)`,
              );
            } else {
              spawnLocalNames.add(element.name.text);
            }
          }
        }
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      spawnLocalNames.has(node.expression.text)
    ) {
      const line = getLine(sourceFile, node);
      const optionsArg = node.arguments[2];
      if (!hasExplicitShellFalse(optionsArg)) {
        errors.push(
          `${normalizedRel}:${line}: ${node.expression.text}() must pass an options object literal with explicit "shell: false"`,
        );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

async function main() {
  const errors = [];

  for (const rootDir of WORKSPACE_ROOTS) {
    let entries;
    try {
      entries = await readdir(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const srcFiles = await collectSourceFiles(path.join(rootDir, entry.name, "src"));
      for (const filePath of srcFiles) {
        const content = await readFile(filePath, "utf8");
        inspectFile(filePath, content, errors);
      }
    }
  }

  if (errors.length > 0) {
    console.error("Subprocess safety violations detected:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log("All subprocess imports and spawn calls satisfy shell-free invariants.");
}

await main();
