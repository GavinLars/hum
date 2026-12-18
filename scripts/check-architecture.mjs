import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const WORKSPACE_ROOTS = ["packages", "apps"];
const DEFAULT_MAX_FILE_LINES = 700;

/**
 * Shrink-only ceiling for legacy files that existed above DEFAULT_MAX_FILE_LINES
 * when this guardrail was introduced. Never add new entries; lower or remove as files split.
 */
const LEGACY_LINE_LIMITS = new Map([["packages/db/src/repositories/track-repository.ts", 870]]);

const RAW_SQL_STRICT_PREFIXES = ["packages/db/src/", "packages/playlist-engine/src/"];

/**
 * Forbidden domain synonyms from docs/glossary.md ("Do NOT use").
 * Checked against declared identifier tokens and string-literal union members in non-test source files.
 */
const FORBIDDEN_SINGLE_TOKENS = new Set(["song", "songs", "favorite", "favorites"]);
const FORBIDDEN_PAIR_TOKENS = [
  ["audio", "item"],
  ["audio", "items"],
  ["music", "file"],
  ["music", "files"],
  ["thumb", "up"],
  ["thumbs", "up"],
];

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
    } else if (entry.isFile() && /\.(ts|tsx|mts)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function toPosixRelative(filePath) {
  return path.relative(process.cwd(), filePath).split(path.sep).join("/");
}

function getLine(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function isTestFile(relPosixPath) {
  return /\.test\.(ts|tsx|mts)$/.test(relPosixPath);
}

async function loadWorkspaceExports() {
  const exportsByPackage = new Map();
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
      const pkgJsonPath = path.join(rootDir, entry.name, "package.json");
      try {
        const pkgJson = JSON.parse(await readFile(pkgJsonPath, "utf8"));
        if (typeof pkgJson.name !== "string") {
          continue;
        }
        const allowedSubpaths = new Set(["."]);
        if (pkgJson.exports && typeof pkgJson.exports === "object") {
          for (const key of Object.keys(pkgJson.exports)) {
            if (key.startsWith(".")) {
              allowedSubpaths.add(key);
            }
          }
        }
        exportsByPackage.set(pkgJson.name, allowedSubpaths);
      } catch {
        // Ignore directories without package.json.
      }
    }
  }
  return exportsByPackage;
}

function checkImports(relPosixPath, sourceFile, exportsByPackage, errors) {
  function checkSpecifier(specifier, node) {
    const line = getLine(sourceFile, node);
    const workspaceMatch = /^(@hum\/[^/]+)\/(.+)$/.exec(specifier);
    if (workspaceMatch) {
      const pkgName = workspaceMatch[1];
      const subpath = `./${workspaceMatch[2]}`;
      const allowedSubpaths = exportsByPackage.get(pkgName);
      if (!allowedSubpaths || !allowedSubpaths.has(subpath)) {
        errors.push(
          `${relPosixPath}:${line}: forbidden cross-package deep import "${specifier}" (only public exports of "${pkgName}" are allowed)`,
        );
      }
      return;
    }
    if (specifier.startsWith(".")) {
      const resolved = path.resolve(path.dirname(relPosixPath), specifier);
      const resolvedRel = toPosixRelative(resolved);
      const ownerMatch = /^((?:packages|apps)\/[^/]+)\//.exec(relPosixPath);
      const targetMatch = /^((?:packages|apps)\/[^/]+)\//.exec(resolvedRel);
      if (ownerMatch && targetMatch && ownerMatch[1] !== targetMatch[1]) {
        errors.push(
          `${relPosixPath}:${line}: forbidden relative cross-workspace import "${specifier}" -> "${resolvedRel}"`,
        );
      }
    }
  }

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node.moduleSpecifier.text, node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      checkSpecifier(node.arguments[0].text, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function checkStrictSqlProjection(relPosixPath, sourceFile, errors) {
  if (!RAW_SQL_STRICT_PREFIXES.some((prefix) => relPosixPath.startsWith(prefix))) {
    return;
  }

  const wildcardSelectPattern = /\bSELECT\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?\*/i;

  function checkText(text, node) {
    if (wildcardSelectPattern.test(text)) {
      const line = getLine(sourceFile, node);
      errors.push(
        `${relPosixPath}:${line}: raw SQL must select explicit columns derived from a z.strictObject schema (forbidden SELECT *)`,
      );
    }
  }

  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkText(node.text, node);
    } else if (ts.isTemplateExpression(node)) {
      checkText(node.head.text, node.head);
      for (const span of node.templateSpans) {
        checkText(span.literal.text, span.literal);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function splitIdentifierTokens(rawName) {
  return rawName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((token) => token.length > 0)
    .map((token) => token.toLowerCase());
}

function findForbiddenGlossaryTerm(rawName) {
  const tokens = splitIdentifierTokens(rawName);
  for (const token of tokens) {
    if (FORBIDDEN_SINGLE_TOKENS.has(token)) {
      return token;
    }
  }
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const curr = tokens[i];
    const next = tokens[i + 1];
    for (const [first, second] of FORBIDDEN_PAIR_TOKENS) {
      if (curr === first && next === second) {
        return `${first}${second}`;
      }
    }
  }
  return null;
}

function checkGlossaryTerms(relPosixPath, sourceFile, errors) {
  function reportIfForbidden(rawName, node) {
    const matched = findForbiddenGlossaryTerm(rawName);
    if (!matched) {
      return;
    }
    const line = getLine(sourceFile, node);
    errors.push(
      `${relPosixPath}:${line}: forbidden glossary synonym "${rawName}" (matched "${matched}"); use canonical terms from docs/glossary.md (e.g. Track, Preference)`,
    );
  }

  function visit(node) {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isEnumMember(node) ||
        ts.isParameter(node) ||
        ts.isPropertySignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isMethodSignature(node)) &&
      node.name &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      reportIfForbidden(node.name.text, node.name);
    } else if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
      reportIfForbidden(node.literal.text, node.literal);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

async function main() {
  const errors = [];
  let checkedCount = 0;
  const exportsByPackage = await loadWorkspaceExports();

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
        const relPosixPath = toPosixRelative(filePath);
        const content = await readFile(filePath, "utf8");
        const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
        checkedCount += 1;

        checkImports(relPosixPath, sourceFile, exportsByPackage, errors);

        if (!isTestFile(relPosixPath)) {
          checkStrictSqlProjection(relPosixPath, sourceFile, errors);
          checkGlossaryTerms(relPosixPath, sourceFile, errors);

          const lineCount = content.split(/\r?\n/).length;
          const maxLines = LEGACY_LINE_LIMITS.get(relPosixPath) ?? DEFAULT_MAX_FILE_LINES;
          if (lineCount > maxLines) {
            errors.push(
              `${relPosixPath}: ${lineCount} lines exceeds the ${maxLines}-line deep-module ceiling; decompose into focused internal modules`,
            );
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error("Architecture guardrail violations detected:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `arch:check passed (${checkedCount} files: no deep imports, no raw SELECT *, canonical glossary terms, within file-size ceilings).`,
  );
}

await main();
