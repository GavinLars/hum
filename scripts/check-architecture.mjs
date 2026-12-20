import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const WORKSPACE_ROOTS = ["packages", "apps"];
const DEFAULT_MAX_FILE_LINES = 700;

/**
 * Shrink-only ceiling for legacy files that existed above DEFAULT_MAX_FILE_LINES
 * when this guardrail was introduced. Never add new entries; lower or remove as files split.
 */
const LEGACY_LINE_LIMITS = new Map([["packages/db/src/repositories/track-repository.ts", 825]]);
const DEFAULT_MAX_CSS_LINES = 1500;
const LEGACY_CSS_LINE_LIMITS = new Map([["apps/web/src/styles/app.css", 8200]]);
const WEB_STYLES_DIR = "apps/web/src/styles";
const WEB_COMPONENTS_PREFIX = "apps/web/src/components/";
const CONSUMER_COPY_JSX_ATTRS = new Set(["aria-label", "title", "placeholder"]);
const FORBIDDEN_CONSUMER_COPY_PATTERNS = [
  { label: "SQLite", pattern: /\bsqlite\b/i },
  { label: "IndexedDB", pattern: /\bindexeddb\b/i },
  { label: "FFmpeg", pattern: /\bffmpeg\b/i },
  { label: "WebKit", pattern: /\bwebkit\b/i },
  { label: "<audio>", pattern: /<audio>/i },
];

const RAW_SQL_STRICT_PREFIXES = ["packages/db/src/", "packages/playlist-engine/src/"];
const ALLOWED_WEB_AUDIO_FILE = "apps/web/src/player/web-audio-eq.ts";
const FORBIDDEN_WEB_AUDIO_IDENTIFIERS = new Set([
  "AudioContext",
  "webkitAudioContext",
  "createMediaElementSource",
]);
const FORBIDDEN_MEDIA_SESSION_ACTIONS = new Set(["seekbackward", "seekforward"]);
const WEB_INDEX_HTML_PATH = "apps/web/index.html";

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

function checkIosPwaAudioInvariants(relPosixPath, sourceFile, errors) {
  if (!relPosixPath.startsWith("apps/web/src/")) {
    return;
  }

  function visit(node) {
    // 1. iOS WebKit Web Audio containment: only web-audio-eq.ts (which guards isIosWebKit()) may touch AudioContext.
    if (relPosixPath !== ALLOWED_WEB_AUDIO_FILE && ts.isIdentifier(node)) {
      if (FORBIDDEN_WEB_AUDIO_IDENTIFIERS.has(node.text)) {
        const line = getLine(sourceFile, node);
        errors.push(
          `${relPosixPath}:${line}: forbidden direct Web Audio API identifier "${node.text}" outside ${ALLOWED_WEB_AUDIO_FILE} (attaching AudioContext on iOS WebKit silences background playback)`,
        );
      }
    }

    // 2. iOS Lock Screen controls: never register seekbackward/seekforward on MediaSession.
    if (
      ts.isStringLiteral(node) &&
      FORBIDDEN_MEDIA_SESSION_ACTIONS.has(node.text) &&
      node.parent &&
      ts.isCallExpression(node.parent)
    ) {
      const callee = node.parent.expression;
      const calleeName = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : null;
      if (calleeName === "setActionHandler" || calleeName === "register") {
        const line = getLine(sourceFile, node);
        errors.push(
          `${relPosixPath}:${line}: forbidden MediaSession action "${node.text}" (causes iOS Lock Screen to replace track skip buttons with +/-10s seek)`,
        );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function checkConsumerCopyLeaks(relPosixPath, sourceFile, errors) {
  if (!relPosixPath.startsWith(WEB_COMPONENTS_PREFIX) || !relPosixPath.endsWith(".tsx")) {
    return;
  }

  function inspectCopyText(text, node) {
    if (text.trim().length === 0) {
      return;
    }
    for (const { label, pattern } of FORBIDDEN_CONSUMER_COPY_PATTERNS) {
      if (pattern.test(text)) {
        const line = getLine(sourceFile, node);
        errors.push(
          `${relPosixPath}:${line}: consumer-facing JSX leaks internal implementation term "${label}"; use plain user-facing copy instead`,
        );
      }
    }
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      inspectCopyText(node.getText(sourceFile), node);
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      if (CONSUMER_COPY_JSX_ATTRS.has(node.name.text) && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          inspectCopyText(node.initializer.text, node.initializer);
        } else if (
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression &&
          (ts.isStringLiteral(node.initializer.expression) ||
            ts.isNoSubstitutionTemplateLiteral(node.initializer.expression))
        ) {
          inspectCopyText(node.initializer.expression.text, node.initializer.expression);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

async function checkStylesheetCeilings(errors) {
  let entries;
  try {
    entries = await readdir(WEB_STYLES_DIR, { withFileTypes: true });
  } catch {
    return 0;
  }

  let cssCount = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".css")) {
      continue;
    }
    cssCount += 1;
    const fullPath = path.join(WEB_STYLES_DIR, entry.name);
    const relPosixPath = toPosixRelative(fullPath);
    const content = await readFile(fullPath, "utf8");
    const lineCount = content.split(/\r?\n/).length;
    const maxLines = LEGACY_CSS_LINE_LIMITS.get(relPosixPath) ?? DEFAULT_MAX_CSS_LINES;
    if (lineCount > maxLines) {
      errors.push(
        `${relPosixPath}: ${lineCount} lines exceeds the ${maxLines}-line stylesheet ceiling; split new styles into focused domain CSS modules`,
      );
    }
  }
  return cssCount;
}

async function checkIosViewportHtml(errors) {
  let html;
  try {
    html = await readFile(WEB_INDEX_HTML_PATH, "utf8");
  } catch {
    errors.push(`${WEB_INDEX_HTML_PATH}: missing web entry HTML`);
    return;
  }

  const viewportMatch =
    /<meta\b[^>]*name=["']viewport["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(html);
  const contentFirstMatch =
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']viewport["'][^>]*>/i.exec(html);
  const viewportContent = viewportMatch?.[1] ?? contentFirstMatch?.[1] ?? "";

  for (const token of ["viewport-fit=cover", "maximum-scale=1.0", "user-scalable=no"]) {
    if (!viewportContent.includes(token)) {
      errors.push(
        `${WEB_INDEX_HTML_PATH}: viewport meta must include "${token}" to prevent iOS Safari auto-zoom and Dynamic Island overlap`,
      );
    }
  }

  if (
    !/<meta\b[^>]*name=["']apple-mobile-web-app-capable["'][^>]*content=["']yes["']/i.test(html)
  ) {
    errors.push(
      `${WEB_INDEX_HTML_PATH}: missing apple-mobile-web-app-capable="yes" meta tag for iOS Home Screen PWA`,
    );
  }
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
          checkIosPwaAudioInvariants(relPosixPath, sourceFile, errors);
          checkConsumerCopyLeaks(relPosixPath, sourceFile, errors);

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

  await checkIosViewportHtml(errors);
  const cssCount = await checkStylesheetCeilings(errors);

  if (errors.length > 0) {
    console.error("Architecture guardrail violations detected:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `arch:check passed (${checkedCount} TS files, ${cssCount} CSS files: no deep imports, no raw SELECT *, canonical glossary terms, clean consumer copy, iOS PWA audio/viewport guards, within file-size ceilings).`,
  );
}

await main();
