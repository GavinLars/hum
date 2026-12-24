import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const WORKSPACE_ROOTS = ["packages", "apps"];
const DEFAULT_MAX_FILE_LINES = 700;

/**
 * Shrink-only ceiling for legacy files that existed above DEFAULT_MAX_FILE_LINES
 * when this guardrail was introduced. Never add new entries; lower or remove as files split.
 */
const LEGACY_LINE_LIMITS = new Map();
const DEFAULT_MAX_CSS_LINES = 1500;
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
const ALLOWED_HISTORY_ROUTING_FILE = "apps/web/src/hooks/use-url-routing.ts";
const ALLOWED_GLOBAL_ESCAPE_FILE = "apps/web/src/hooks/use-overlay-dialog.ts";
const ALLOWED_CONTENT_RATING_BADGE_FILE = "apps/web/src/components/ContentRatingBadge.tsx";
const WEB_MAIN_TSX_PATH = "apps/web/src/main.tsx";
const GITIGNORE_PATH = ".gitignore";
const DOMAIN_FAMILY_MODE_PATH = "packages/domain/src/family-mode.ts";
const CLEAN_AUDIO_WORDLIST_PATH = "scripts/clean-audio/explicit_words.txt";
const PYTHON_HELPER_DIRS = [
  "scripts/artist-media",
  "scripts/audio-features",
  "scripts/clean-audio",
  "scripts/lyrics",
];
const REQUIRED_GITIGNORE_ENTRIES = [
  ".venv-audio-features/",
  ".venv-clean-audio/",
  ".venv-lyrics/",
  "data/artist-media/",
  "data/clean-variants/",
  "data/transcode-cache/",
  "apps/ios/Hum.xcodeproj/",
  "apps/ios/Config/Signing.local.xcconfig",
  "apps/ios/Config/ExportOptions.plist",
];
const FORBIDDEN_EXPLICIT_BADGE_CLASS_PATTERN =
  /\b(?:explicit-badge|content-rating-explicit-badge|content-rating-clean-badge)\b/;
const FORBIDDEN_WEB_AUDIO_IDENTIFIERS = new Set([
  "AudioContext",
  "webkitAudioContext",
  "createMediaElementSource",
]);
const FORBIDDEN_MEDIA_SESSION_ACTIONS = new Set(["seekbackward", "seekforward"]);
const EXCLUDED_STATE_SETTER_NAMES = new Set(["setTimeout", "setInterval", "setImmediate"]);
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

function checkWebAppRuntimeDiscipline(relPosixPath, sourceFile, errors) {
  if (!relPosixPath.startsWith("apps/web/src/")) {
    return;
  }

  // Collect same-file named function bodies so addEventListener("keydown", handleKeyDown) can be inspected.
  const namedFunctionBodies = new Map();
  function indexFunctions(node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      namedFunctionBodies.set(node.name.text, node.body);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      namedFunctionBodies.set(node.name.text, node.initializer.body);
    }
    ts.forEachChild(node, indexFunctions);
  }
  indexFunctions(sourceFile);

  function subtreeReferencesEscapeKey(rootNode) {
    let found = false;
    function scan(node) {
      if (found) {
        return;
      }
      if (ts.isStringLiteral(node) && node.text === "Escape") {
        found = true;
        return;
      }
      ts.forEachChild(node, scan);
    }
    scan(rootNode);
    return found;
  }

  function checkUpdaterBody(updaterBody, setterName) {
    function scan(node) {
      // Do not descend into nested function declarations/expressions inside the updater.
      if (
        node !== updaterBody &&
        (ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node) ||
          ts.isFunctionDeclaration(node))
      ) {
        return;
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        node.left.name.text === "current"
      ) {
        const line = getLine(sourceFile, node);
        errors.push(
          `${relPosixPath}:${line}: forbidden ref mutation "${node.left.getText(sourceFile)} = ..." inside React state updater "${setterName}(prev => ...)" (runs twice in StrictMode)`,
        );
      } else if (ts.isCallExpression(node)) {
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.expression.getText(sourceFile).includes("localStorage") &&
          (node.expression.name.text === "setItem" ||
            node.expression.name.text === "removeItem" ||
            node.expression.name.text === "clear")
        ) {
          const line = getLine(sourceFile, node);
          errors.push(
            `${relPosixPath}:${line}: forbidden localStorage mutation inside React state updater "${setterName}(prev => ...)"`,
          );
        } else if (
          ts.isIdentifier(node.expression) &&
          /^(write|save|persist)[A-Z]/.test(node.expression.text)
        ) {
          const line = getLine(sourceFile, node);
          errors.push(
            `${relPosixPath}:${line}: forbidden storage side effect "${node.expression.text}()" inside React state updater "${setterName}(prev => ...)"`,
          );
        }
      }
      ts.forEachChild(node, scan);
    }
    scan(updaterBody);
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      // 1. History API containment: only use-url-routing.ts may call pushState / replaceState.
      if (
        relPosixPath !== ALLOWED_HISTORY_ROUTING_FILE &&
        ts.isPropertyAccessExpression(node.expression) &&
        (node.expression.name.text === "pushState" || node.expression.name.text === "replaceState")
      ) {
        const line = getLine(sourceFile, node);
        errors.push(
          `${relPosixPath}:${line}: forbidden direct history.${node.expression.name.text}() outside ${ALLOWED_HISTORY_ROUTING_FILE} (route changes must flow through useUrlRouting)`,
        );
      }

      // 2. Single-layer Escape stack: forbid global window/document keydown Escape listeners outside use-overlay-dialog.ts.
      if (
        relPosixPath !== ALLOWED_GLOBAL_ESCAPE_FILE &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "addEventListener" &&
        ts.isIdentifier(node.expression.expression) &&
        (node.expression.expression.text === "window" ||
          node.expression.expression.text === "document")
      ) {
        const eventArg = node.arguments[0];
        const listenerArg = node.arguments[1];
        if (
          eventArg &&
          ts.isStringLiteral(eventArg) &&
          eventArg.text === "keydown" &&
          listenerArg
        ) {
          let bodyToInspect = null;
          if (ts.isArrowFunction(listenerArg) || ts.isFunctionExpression(listenerArg)) {
            bodyToInspect = listenerArg.body;
          } else if (ts.isIdentifier(listenerArg)) {
            bodyToInspect = namedFunctionBodies.get(listenerArg.text) ?? null;
          }
          if (bodyToInspect && subtreeReferencesEscapeKey(bodyToInspect)) {
            const line = getLine(sourceFile, node);
            errors.push(
              `${relPosixPath}:${line}: forbidden global Escape keydown listener outside ${ALLOWED_GLOBAL_ESCAPE_FILE} (use useEscapeLayer so Escape dismisses only the topmost overlay)`,
            );
          }
        }
      }

      // 3. React setState(prev => ...) purity: forbid ref/storage side effects inside functional updaters.
      if (
        ts.isIdentifier(node.expression) &&
        /^set[A-Z]/.test(node.expression.text) &&
        !EXCLUDED_STATE_SETTER_NAMES.has(node.expression.text)
      ) {
        const updaterArg = node.arguments[0];
        if (updaterArg && (ts.isArrowFunction(updaterArg) || ts.isFunctionExpression(updaterArg))) {
          checkUpdaterBody(updaterArg.body, node.expression.text);
        }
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

  function inspectRenderedStringExpr(expr) {
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      inspectCopyText(expr.text, expr);
    } else if (ts.isTemplateExpression(expr)) {
      inspectCopyText(expr.head.text, expr.head);
      for (const span of expr.templateSpans) {
        inspectCopyText(span.literal.text, span.literal);
      }
    } else if (ts.isConditionalExpression(expr)) {
      inspectRenderedStringExpr(expr.whenTrue);
      inspectRenderedStringExpr(expr.whenFalse);
    } else if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        inspectRenderedStringExpr(expr.right);
      }
    } else if (ts.isParenthesizedExpression(expr)) {
      inspectRenderedStringExpr(expr.expression);
    }
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      inspectCopyText(node.getText(sourceFile), node);
    } else if (
      ts.isJsxExpression(node) &&
      node.expression &&
      node.parent &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    ) {
      inspectRenderedStringExpr(node.expression);
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      if (
        node.name.text === "className" &&
        relPosixPath !== ALLOWED_CONTENT_RATING_BADGE_FILE &&
        node.initializer
      ) {
        const classText = ts.isStringLiteral(node.initializer)
          ? node.initializer.text
          : node.initializer.getText(sourceFile);
        const badgeMatch = FORBIDDEN_EXPLICIT_BADGE_CLASS_PATTERN.exec(classText);
        if (badgeMatch) {
          const line = getLine(sourceFile, node);
          errors.push(
            `${relPosixPath}:${line}: forbidden hand-rolled explicit/clean badge class "${badgeMatch[0]}" outside ${ALLOWED_CONTENT_RATING_BADGE_FILE}; render <ContentRatingBadge track={track} /> instead`,
          );
        }
      }
      if (CONSUMER_COPY_JSX_ATTRS.has(node.name.text) && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          inspectCopyText(node.initializer.text, node.initializer);
        } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          inspectRenderedStringExpr(node.initializer.expression);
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
  const existingCssNames = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".css")) {
      continue;
    }
    cssCount += 1;
    existingCssNames.add(entry.name);
    const fullPath = path.join(WEB_STYLES_DIR, entry.name);
    const relPosixPath = toPosixRelative(fullPath);
    const content = await readFile(fullPath, "utf8");
    const lineCount = content.split(/\r?\n/).length;
    const maxLines = DEFAULT_MAX_CSS_LINES;
    if (lineCount > maxLines) {
      errors.push(
        `${relPosixPath}: ${lineCount} lines exceeds the ${maxLines}-line stylesheet ceiling; split new styles into focused domain CSS modules`,
      );
    }
  }

  // Verify CSS manifest parity between app.css / main.tsx imports and files in apps/web/src/styles/.
  const importedCssNames = new Set();
  try {
    const appCss = await readFile(path.join(WEB_STYLES_DIR, "app.css"), "utf8");
    for (const match of appCss.matchAll(/@import\s+["']\.\/([^"']+\.css)["']\s*;/g)) {
      const target = match[1];
      if (target) {
        importedCssNames.add(target);
        if (!existingCssNames.has(target)) {
          errors.push(
            `${WEB_STYLES_DIR}/app.css: broken @import "./${target}" (stylesheet not found in ${WEB_STYLES_DIR})`,
          );
        }
      }
    }
  } catch {
    errors.push(`${WEB_STYLES_DIR}/app.css: missing root stylesheet entry`);
  }

  try {
    const mainTsx = await readFile(WEB_MAIN_TSX_PATH, "utf8");
    for (const match of mainTsx.matchAll(/import\s+["']\.\/styles\/([^"']+\.css)["']\s*;/g)) {
      const target = match[1];
      if (target) {
        importedCssNames.add(target);
        if (!existingCssNames.has(target)) {
          errors.push(
            `${WEB_MAIN_TSX_PATH}: broken CSS import "./styles/${target}" (stylesheet not found in ${WEB_STYLES_DIR})`,
          );
        }
      }
    }
  } catch {
    errors.push(`${WEB_MAIN_TSX_PATH}: missing web entrypoint`);
  }

  for (const cssName of existingCssNames) {
    if (!importedCssNames.has(cssName)) {
      errors.push(
        `${WEB_STYLES_DIR}/${cssName}: orphaned stylesheet is not imported by app.css or main.tsx`,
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

async function checkCrossRuntimeCleanAudioContracts(errors) {
  // 1. Verify .gitignore hygiene for local AI venvs and generated clean audio artifacts.
  try {
    const gitignore = await readFile(GITIGNORE_PATH, "utf8");
    const lines = new Set(
      gitignore
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("#")),
    );
    for (const required of REQUIRED_GITIGNORE_ENTRIES) {
      if (!lines.has(required)) {
        errors.push(
          `${GITIGNORE_PATH}: missing required ignore entry "${required}" for local AI venvs / clean audio derivatives`,
        );
      }
    }
  } catch {
    errors.push(`${GITIGNORE_PATH}: missing repository .gitignore`);
  }

  // 2. Verify cross-runtime profanity wordlist parity between @hum/domain and scripts/clean-audio/explicit_words.txt.
  try {
    const domainSrc = await readFile(DOMAIN_FAMILY_MODE_PATH, "utf8");
    const wordlistText = await readFile(CLEAN_AUDIO_WORDLIST_PATH, "utf8");
    const domainSourceFile = ts.createSourceFile(
      DOMAIN_FAMILY_MODE_PATH,
      domainSrc,
      ts.ScriptTarget.Latest,
      true,
    );

    const domainPatterns = [];
    function collectPatterns(node) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "EXPLICIT_LYRICS_PATTERNS" &&
        node.initializer &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        for (const el of node.initializer.elements) {
          if (!ts.isObjectLiteralExpression(el)) {
            continue;
          }
          for (const prop of el.properties) {
            if (
              ts.isPropertyAssignment(prop) &&
              ts.isIdentifier(prop.name) &&
              prop.name.text === "pattern" &&
              ts.isRegularExpressionLiteral(prop.initializer)
            ) {
              const raw = prop.initializer.text;
              const lastSlash = raw.lastIndexOf("/");
              if (lastSlash > 1) {
                domainPatterns.push(raw.slice(1, lastSlash));
              }
            }
          }
        }
      }
      ts.forEachChild(node, collectPatterns);
    }
    collectPatterns(domainSourceFile);

    const pythonRegexEntries = new Set();
    const pythonPlainWords = new Set();
    for (const rawLine of wordlistText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith("#")) {
        continue;
      }
      if (line.toLowerCase().startsWith("regex:")) {
        pythonRegexEntries.add(line.slice(6).trim());
      } else {
        pythonPlainWords.add(line.toLowerCase());
      }
    }

    if (domainPatterns.length === 0) {
      errors.push(
        `${DOMAIN_FAMILY_MODE_PATH}: failed to extract EXPLICIT_LYRICS_PATTERNS for cross-runtime parity check`,
      );
    } else {
      for (const patternBody of domainPatterns) {
        const simpleWordMatch = /^\\b([a-z]+)\\b$/i.exec(patternBody);
        const matchedAsPlainWord =
          simpleWordMatch?.[1] !== undefined &&
          pythonPlainWords.has(simpleWordMatch[1].toLowerCase());
        if (!pythonRegexEntries.has(patternBody) && !matchedAsPlainWord) {
          errors.push(
            `${CLEAN_AUDIO_WORDLIST_PATH}: missing @hum/domain EXPLICIT_LYRICS_PATTERNS entry "${patternBody}" (keep TS lyrics scanner and Python stem-splicer wordlist in sync)`,
          );
        }
      }
    }
  } catch (err) {
    errors.push(
      `Cross-runtime clean-audio wordlist parity check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 3. Verify Python helper scripts never invoke shell-enabled subprocesses and sandbox FFmpeg decode.
  for (const dir of PYTHON_HELPER_DIRS) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".py")) {
        continue;
      }
      const relPosixPath = `${dir}/${entry.name}`;
      const pySource = await readFile(path.join(dir, entry.name), "utf8");
      if (/\bshell\s*=\s*True\b/.test(pySource)) {
        errors.push(`${relPosixPath}: forbidden subprocess shell=True in Python helper`);
      }
      if (/\bos\.(?:system|popen)\s*\(/.test(pySource)) {
        errors.push(`${relPosixPath}: forbidden os.system()/os.popen() in Python helper`);
      }
      if (
        entry.name === "clean_audio.py" ||
        entry.name === "analyze_features.py" ||
        entry.name === "prepare-hero-video.py"
      ) {
        if (
          !pySource.includes('"-protocol_whitelist"') ||
          !pySource.includes('"-format_whitelist"')
        ) {
          errors.push(
            `${relPosixPath}: FFmpeg decode must pass -protocol_whitelist and -format_whitelist`,
          );
        }
      }
      if (entry.name === "prepare-hero-video.py") {
        if (
          !pySource.includes('"-an"') ||
          !pySource.includes('"-movflags"') ||
          !pySource.includes('"+faststart"') ||
          !pySource.includes("shell=False")
        ) {
          errors.push(
            `${relPosixPath}: hero video preparation must enforce -an, -movflags +faststart, and shell=False`,
          );
        }
        if (
          !pySource.includes("PRAGMA journal_mode = WAL") ||
          !pySource.includes("PRAGMA busy_timeout") ||
          !pySource.includes("PRAGMA foreign_keys = ON")
        ) {
          errors.push(
            `${relPosixPath}: SQLite connection must enable WAL, foreign_keys=ON, and busy_timeout`,
          );
        }
      }
      if (entry.name === "dsp_features.py") {
        if (!/MAX_VALID_BPM\s*=\s*400(?:\.0)?\b/.test(pySource)) {
          errors.push(
            `${relPosixPath}: must enforce MAX_VALID_BPM = 400.0 to match @hum/domain AudioFeaturesBpmSchema`,
          );
        }
        if (
          !pySource.includes("PRAGMA journal_mode = WAL") ||
          !pySource.includes("PRAGMA busy_timeout") ||
          !pySource.includes("PRAGMA foreign_keys = ON")
        ) {
          errors.push(
            `${relPosixPath}: SQLite connection must enable WAL, foreign_keys=ON, and busy_timeout`,
          );
        }
        if (!pySource.includes("loudness_analyzed")) {
          errors.push(
            `${relPosixPath}: python_dsp upserts must set loudness_analyzed = 0 on new rows so FFmpeg loudness analysis is not skipped`,
          );
        }
      }
    }
  }

  // 4. Verify Profile HTTP routes enforce PIN verification + rate limiting and never serialize pinHash/pin_hash.
  const profileRoutesPath = "apps/server/src/routes/profiles.ts";
  try {
    const profileRoutesSrc = await readFile(profileRoutesPath, "utf8");
    if (/\bpin_hash\b/.test(profileRoutesSrc)) {
      errors.push(
        `${profileRoutesPath}: must never reference raw pin_hash column in HTTP route responses`,
      );
    }
    if (
      !profileRoutesSrc.includes("verifyProfilePin") ||
      !profileRoutesSrc.includes("checkPinRateLimit")
    ) {
      errors.push(
        `${profileRoutesPath}: must enforce verifyProfilePin and checkPinRateLimit on PIN-protected Profile operations`,
      );
    }
  } catch (err) {
    errors.push(
      `Profile route security check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 5. Verify Desktop Crossfade & SleepTimer enforce iOS WebKit bypass + fail-closed FamilyMode.
  const crossfadeEnginePath = "apps/web/src/player/crossfade-engine.ts";
  try {
    const crossfadeSrc = await readFile(crossfadeEnginePath, "utf8");
    if (!crossfadeSrc.includes("isIosWebKit")) {
      errors.push(
        `${crossfadeEnginePath}: must explicitly guard iOS WebKit bypass via isIosWebKit`,
      );
    }
    if (
      !crossfadeSrc.includes("isTrackHiddenInFamilyMode") ||
      !crossfadeSrc.includes("resolveStreamVariantForPlayer")
    ) {
      errors.push(
        `${crossfadeEnginePath}: must enforce fail-closed FamilyMode checks (isTrackHiddenInFamilyMode + resolveStreamVariantForPlayer) on Deck B`,
      );
    }
  } catch (err) {
    errors.push(
      `Crossfade iOS/FamilyMode check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const sleepTimerPath = "apps/web/src/player/use-sleep-timer.ts";
  try {
    const sleepTimerSrc = await readFile(sleepTimerPath, "utf8");
    if (!sleepTimerSrc.includes("isIosWebKit")) {
      errors.push(
        `${sleepTimerPath}: must explicitly guard iOS WebKit clean pause via isIosWebKit`,
      );
    }
  } catch (err) {
    errors.push(`SleepTimer iOS check failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 6. Verify hum DJ HTTP routes enforce Profile isolation + FamilyMode + no-store and scoring bounds dj_feedback weights.
  const djRoutesPath = "apps/server/src/routes/dj.ts";
  try {
    const djRoutesSrc = await readFile(djRoutesPath, "utf8");
    if (
      !djRoutesSrc.includes("getActiveProfileId") ||
      !djRoutesSrc.includes("familyMode") ||
      !djRoutesSrc.includes("hideLiveRecordings") ||
      !djRoutesSrc.includes("no-store")
    ) {
      errors.push(
        `${djRoutesPath}: DJ endpoints must enforce getActiveProfileId, familyMode, hideLiveRecordings, and Cache-Control: no-store`,
      );
    }
  } catch (err) {
    errors.push(
      `DJ route isolation check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const djScoringPath = "packages/playlist-engine/src/dj-scoring.ts";
  try {
    const djScoringSrc = await readFile(djScoringPath, "utf8");
    if (!djScoringSrc.includes("DJ_FEEDBACK_WEIGHT_BOUNDS")) {
      errors.push(
        `${djScoringPath}: must enforce bounded DJ_FEEDBACK_WEIGHT_BOUNDS so accumulated feedback cannot override chapter variety or pivot guards`,
      );
    }
  } catch (err) {
    errors.push(
      `DJ scoring bounds check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 7. Verify Account Auth, Admin RBAC, secret-hash non-leakage, and AudioQualityTier single-source invariants (Spec 008 / Retro 008).
  const accountAuthPath = "apps/server/src/account-auth.ts";
  try {
    const accountAuthSrc = await readFile(accountAuthPath, "utf8");
    const accountAuthAst = ts.createSourceFile(
      accountAuthPath,
      accountAuthSrc,
      ts.ScriptTarget.Latest,
      true,
    );
    let accessesEffectiveProfileRole = false;
    function scanAccountAuth(node) {
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === "role" &&
        node.expression.getText(accountAuthAst).endsWith("effectiveProfile")
      ) {
        accessesEffectiveProfileRole = true;
      }
      ts.forEachChild(node, scanAccountAuth);
    }
    scanAccountAuth(accountAuthAst);
    if (
      !accountAuthSrc.includes('authCtx.actor.role !== "admin"') ||
      accessesEffectiveProfileRole
    ) {
      errors.push(
        `${accountAuthPath}: requireAdminMiddleware must check actor.role === "admin" and never trust effectiveProfile.role`,
      );
    }
    if (!accountAuthSrc.includes("expectedSessionId")) {
      errors.push(
        `${accountAuthPath}: impersonation cookies must be cryptographically bound to AccountSession.id`,
      );
    }
  } catch (err) {
    errors.push(
      `Account auth middleware check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const adminProtectedRouteFiles = [
    "apps/server/src/routes/admin-accounts.ts",
    "apps/server/src/routes/admin-transcode-cache.ts",
    "apps/server/src/routes/artist-media.ts",
    "apps/server/src/routes/profiles.ts",
    "apps/server/src/routes/library.ts",
    "apps/server/src/routes/metadata-cleanup.ts",
    "apps/server/src/routes/metadata.ts",
    "apps/server/src/routes/vibes.ts",
    "apps/server/src/routes/family-mode.ts",
    "apps/server/src/routes/tags.ts",
    "apps/server/src/routes/tracks.ts",
    "apps/server/src/routes/eq.ts",
  ];
  for (const routeFile of adminProtectedRouteFiles) {
    try {
      const routeSrc = await readFile(routeFile, "utf8");
      if (!routeSrc.includes("requireAdminMiddleware")) {
        errors.push(
          `${routeFile}: admin-bearing route module must import and enforce requireAdminMiddleware`,
        );
      }
    } catch (err) {
      errors.push(
        `Admin RBAC route check failed for ${routeFile}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Verify no HTTP route file references raw DB secret hash columns, and auth/admin routes enforce no-store + rate limits.
  const serverRoutesDir = "apps/server/src/routes";
  try {
    const routeEntries = await readdir(serverRoutesDir, { withFileTypes: true });
    for (const entry of routeEntries) {
      if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
        continue;
      }
      const relRoutePath = `${serverRoutesDir}/${entry.name}`;
      const routeSrc = await readFile(relRoutePath, "utf8");
      if (/\b(?:password_hash|token_hash|code_hash|pin_hash)\b/.test(routeSrc)) {
        errors.push(
          `${relRoutePath}: must never reference raw secret hash columns (password_hash/token_hash/code_hash/pin_hash) in HTTP routes`,
        );
      }
    }

    const authRoutesSrc = await readFile("apps/server/src/routes/auth.ts", "utf8");
    if (
      !authRoutesSrc.includes("no-store") ||
      !authRoutesSrc.includes("checkLoginRateLimit") ||
      !authRoutesSrc.includes("checkRegisterRateLimit") ||
      !authRoutesSrc.includes("checkSetupAdminRateLimit")
    ) {
      errors.push(
        "apps/server/src/routes/auth.ts: must enforce Cache-Control: no-store and rate limits on login, register, and setup-admin",
      );
    }
    const adminRoutesSrc = await readFile("apps/server/src/routes/admin-accounts.ts", "utf8");
    if (!adminRoutesSrc.includes("no-store")) {
      errors.push("apps/server/src/routes/admin-accounts.ts: must enforce Cache-Control: no-store");
    }
    const adminTranscodeRoutesSrc = await readFile(
      "apps/server/src/routes/admin-transcode-cache.ts",
      "utf8",
    );
    if (
      !adminTranscodeRoutesSrc.includes("no-store") ||
      !/routes\.get\(\s*"\/admin\/transcode-cache\/status"\s*,\s*requireAdmin\b/.test(
        adminTranscodeRoutesSrc,
      ) ||
      !/routes\.post\(\s*"\/admin\/transcode-cache\/prewarm"\s*,\s*requireAdmin\b/.test(
        adminTranscodeRoutesSrc,
      ) ||
      !/routes\.post\(\s*"\/admin\/transcode-cache\/cancel"\s*,\s*requireAdmin\b/.test(
        adminTranscodeRoutesSrc,
      )
    ) {
      errors.push(
        "apps/server/src/routes/admin-transcode-cache.ts: all TranscodePrewarmRunner routes (/status, /prewarm, /cancel) must enforce requireAdmin and Cache-Control: no-store",
      );
    }

    const homeRoutesSrc = await readFile("apps/server/src/routes/home.ts", "utf8");
    if (
      !homeRoutesSrc.includes("getActiveProfileId") ||
      !homeRoutesSrc.includes("familyMode") ||
      !homeRoutesSrc.includes("hideLiveRecordings") ||
      !homeRoutesSrc.includes("no-store") ||
      !homeRoutesSrc.includes("EditorialCollectionIdSchema")
    ) {
      errors.push(
        "apps/server/src/routes/home.ts: Home and EditorialCollection routes must enforce getActiveProfileId, familyMode, hideLiveRecordings, EditorialCollectionIdSchema, and Cache-Control: no-store",
      );
    }

    const personalEqMigrationSrc = await readFile(
      "packages/db/src/migrations/0024-personal-device-eq-profiles.ts",
      "utf8",
    );
    if (
      !personalEqMigrationSrc.includes("INSERT OR IGNORE") ||
      !personalEqMigrationSrc.includes("password_hash IS NOT NULL") ||
      !personalEqMigrationSrc.includes("role = 'admin'") ||
      !personalEqMigrationSrc.includes("VALUES (?, ?, 0,")
    ) {
      errors.push(
        "packages/db/src/migrations/0024-personal-device-eq-profiles.ts: must enforce INSERT OR IGNORE, password_hash IS NOT NULL, role = 'admin', and is_built_in = 0 so Gavin's personal curves never overwrite existing rows or leak to member accounts",
      );
    }
  } catch (err) {
    errors.push(
      `Server route secret-hygiene check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Verify AudioQualityTier single-source schema usage & FFmpeg sandbox flags.
  try {
    const mediaProfileSrc = await readFile("packages/media-streamer/src/profile.ts", "utf8");
    if (
      !mediaProfileSrc.includes("AudioQualityTierSchema") ||
      !mediaProfileSrc.includes('"-protocol_whitelist"') ||
      !mediaProfileSrc.includes('"-format_whitelist"') ||
      !mediaProfileSrc.includes('"-movflags"') ||
      !mediaProfileSrc.includes('"+faststart"')
    ) {
      errors.push(
        "packages/media-streamer/src/profile.ts: must use canonical AudioQualityTierSchema from @hum/domain and enforce FFmpeg -protocol_whitelist/-format_whitelist and -movflags +faststart",
      );
    }
    const transcodeCacheSrc = await readFile(
      "packages/media-streamer/src/transcode-cache.ts",
      "utf8",
    );
    if (
      !transcodeCacheSrc.includes("StreamAudioVariantSchema") ||
      !transcodeCacheSrc.includes("AudioQualityTierSchema") ||
      !transcodeCacheSrc.includes("assertPathContained")
    ) {
      errors.push(
        "packages/media-streamer/src/transcode-cache.ts: TranscodeCache keys must isolate StreamAudioVariant & AudioQualityTier and enforce assertPathContained",
      );
    }
    const liveTranscodeSrc = await readFile(
      "packages/media-streamer/src/live-transcode-stream.ts",
      "utf8",
    );
    if (
      !liveTranscodeSrc.includes('"-protocol_whitelist"') ||
      !liveTranscodeSrc.includes('"-format_whitelist"') ||
      !liveTranscodeSrc.includes("shell: false") ||
      !liveTranscodeSrc.includes('child.kill("SIGKILL")') ||
      !liveTranscodeSrc.includes("options.signal")
    ) {
      errors.push(
        "packages/media-streamer/src/live-transcode-stream.ts: live progressive FFmpeg streaming must enforce -protocol_whitelist, -format_whitelist, shell: false, AbortSignal wiring, and SIGKILL termination on abort",
      );
    }
    const serverSchemasSrc = await readFile("apps/server/src/schemas.ts", "utf8");
    if (!serverSchemasSrc.includes("AudioQualityTierSchema")) {
      errors.push(
        "apps/server/src/schemas.ts: StreamTrackQuerySchema must use canonical AudioQualityTierSchema from @hum/domain",
      );
    }
    const trackRoutesSrc = await readFile("apps/server/src/routes/tracks.ts", "utf8");
    if (!trackRoutesSrc.includes("resolveAudioQualityTier")) {
      errors.push(
        "apps/server/src/routes/tracks.ts: must derive X-Hum-Audio-Quality via @hum/media-streamer resolveAudioQualityTier",
      );
    }
    if (
      !/routes\.patch\(\s*"\/tracks\/:id\/lyrics\/offset"\s*,\s*requireAdmin\b/.test(trackRoutesSrc)
    ) {
      errors.push(
        "apps/server/src/routes/tracks.ts: PATCH /tracks/:id/lyrics/offset mutates library-wide track_lyrics and must enforce requireAdmin",
      );
    }

    // Verify ArtistMedia store magic-byte / path-containment and HTTP route RBAC/nosniff/range invariants (Spec 009 / Retro 010).
    const artistMediaStoreSrc = await readFile(
      "packages/library-indexer/src/artist-media-store.ts",
      "utf8",
    );
    if (
      !artistMediaStoreSrc.includes("validateArtistImageBytes") ||
      !artistMediaStoreSrc.includes("validateArtistHeroVideoBytes") ||
      !artistMediaStoreSrc.includes("detectMp4VideoMagicBytes") ||
      !artistMediaStoreSrc.includes("assertPathContained")
    ) {
      errors.push(
        "packages/library-indexer/src/artist-media-store.ts: must enforce image/MP4 magic-byte validation and assertPathContained",
      );
    }
    const artistMediaRoutesSrc = await readFile("apps/server/src/routes/artist-media.ts", "utf8");
    if (
      !artistMediaRoutesSrc.includes("nosniff") ||
      !artistMediaRoutesSrc.includes("parseByteRangeHeader") ||
      !artistMediaRoutesSrc.includes("maxMultipartBytes")
    ) {
      errors.push(
        "apps/server/src/routes/artist-media.ts: must enforce X-Content-Type-Options: nosniff, RFC 7233 parseByteRangeHeader, and multipart Content-Length cap",
      );
    }
  } catch (err) {
    errors.push(
      `AudioQualityTier / TranscodeCache / ArtistMedia guardrail check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function collectSwiftFiles(dirPath) {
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
      files.push(...(await collectSwiftFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".swift")) {
      files.push(fullPath);
    }
  }
  return files;
}

const FORBIDDEN_IOS_COPY_PATTERNS = [
  ...FORBIDDEN_CONSUMER_COPY_PATTERNS,
  { label: "OSStatus", pattern: /\bOSStatus\b/ },
  { label: "Application Support", pattern: /\bApplication Support\b/ },
];

async function checkIosNativeInvariants(errors) {
  const swiftRoots = ["apps/ios/HumApp", "apps/ios/Packages/HumKit/Sources"];
  const swiftFiles = [];
  for (const root of swiftRoots) {
    swiftFiles.push(...(await collectSwiftFiles(root)));
  }

  for (const filePath of swiftFiles) {
    const relPosixPath = toPosixRelative(filePath);
    const content = await readFile(filePath, "utf8");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
        continue;
      }

      // 1. Canonical glossary terms in non-test Swift declarations.
      const declMatch =
        /\b(?:struct|class|actor|enum|protocol|typealias|func|var|let|case)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          line,
        );
      if (declMatch?.[1]) {
        const forbidden = findForbiddenGlossaryTerm(declMatch[1]);
        if (forbidden) {
          errors.push(
            `${relPosixPath}:${i + 1}: forbidden glossary synonym "${declMatch[1]}" (matched "${forbidden}"); use canonical docs/glossary.md terms`,
          );
        }
      }

      // 2. Bearer tokens / passwords must NEVER be stored in UserDefaults.
      if (
        /\b(?:UserDefaults|userDefaults)\b/.test(line) &&
        /\b(?:token|bearer|password|secret)\b/i.test(line)
      ) {
        errors.push(
          `${relPosixPath}:${i + 1}: forbidden credential/token reference in UserDefaults (Bearer tokens must live strictly in Keychain)`,
        );
      }

      // 3. Consumer-facing copy in HumApp must not leak engineering/OS jargon.
      if (relPosixPath.startsWith("apps/ios/HumApp/")) {
        for (const strMatch of line.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)) {
          const literal = strMatch[1] ?? "";
          for (const { label, pattern } of FORBIDDEN_IOS_COPY_PATTERNS) {
            if (pattern.test(literal)) {
              errors.push(
                `${relPosixPath}:${i + 1}: consumer-facing iOS/CarPlay string leaks internal term "${label}"`,
              );
            }
          }
        }
      }
    }
  }

  // 4. Keychain accessibility, iCloud backup exclusion, FamilyMode, Lock Screen & iOS SDK compile checks.
  try {
    const sessionStoreSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Auth/SessionStore.swift",
      "utf8",
    );
    if (!sessionStoreSrc.includes("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly")) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Auth/SessionStore.swift: KeychainSessionStore must enforce kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly",
      );
    }

    const nowPlayingSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Audio/NowPlayingController.swift",
      "utf8",
    );
    if (
      !nowPlayingSrc.includes("skipForwardCommand.isEnabled = false") ||
      !nowPlayingSrc.includes("skipBackwardCommand.isEnabled = false")
    ) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Audio/NowPlayingController.swift: must explicitly keep skipForwardCommand and skipBackwardCommand disabled",
      );
    }
    let inMacOsGuard = false;
    const npLines = nowPlayingSrc.split(/\r?\n/);
    for (let i = 0; i < npLines.length; i += 1) {
      const trimmed = (npLines[i] ?? "").trim();
      if (trimmed.startsWith("#if os(macOS)")) {
        inMacOsGuard = true;
      } else if (trimmed.startsWith("#endif")) {
        inMacOsGuard = false;
      } else if (trimmed.includes("infoCenter.playbackState") && !inMacOsGuard) {
        errors.push(
          `apps/ios/Packages/HumKit/Sources/HumKit/Audio/NowPlayingController.swift:${i + 1}: MPNowPlayingInfoCenter.playbackState is unavailable on iOS and must be wrapped in #if os(macOS)`,
        );
      }
    }

    const offlineStoreSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Offline/OfflineStore.swift",
      "utf8",
    );
    if (!offlineStoreSrc.includes("isExcludedFromBackup = true")) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Offline/OfflineStore.swift: must set URLResourceValues.isExcludedFromBackup = true on offline directories and files",
      );
    }

    const outboxSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Offline/OfflineMutationOutbox.swift",
      "utf8",
    );
    if (!outboxSrc.includes("isExcludedFromBackup = true") || !outboxSrc.includes("isFlushing")) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Offline/OfflineMutationOutbox.swift: must enforce isExcludedFromBackup = true and actor-reentrant flush serialization (isFlushing)",
      );
    }

    const offlineModelsSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Offline/OfflineModels.swift",
      "utf8",
    );
    if (!offlineModelsSrc.includes("X-Hum-Audio-Variant")) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Offline/OfflineModels.swift: OfflineVariantGuard must validate X-Hum-Audio-Variant fail-closed",
      );
    }

    const engineSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Audio/HumAudioEngine.swift",
      "utf8",
    );
    if (!engineSrc.includes("matchesRequiredFamilyModeVariant")) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Audio/HumAudioEngine.swift: must enforce fail-closed FamilyMode variant validation before adopting gapless/repeat-one items",
      );
    }

    const entitlementsSrc = await readFile("apps/ios/HumApp/CarPlay.entitlements", "utf8");
    if (!entitlementsSrc.includes("com.apple.developer.carplay-audio")) {
      errors.push(
        "apps/ios/HumApp/CarPlay.entitlements: must declare com.apple.developer.carplay-audio entitlement",
      );
    }

    const infoPlistSrc = await readFile("apps/ios/HumApp/Info.plist", "utf8");
    for (const required of [
      "CPTemplateApplicationSceneSessionRoleApplication",
      "UIBackgroundModes",
      "<string>audio</string>",
      "ITSAppUsesNonExemptEncryption",
    ]) {
      if (!infoPlistSrc.includes(required)) {
        errors.push(`apps/ios/HumApp/Info.plist: missing required iOS/CarPlay entry "${required}"`);
      }
    }

    // 5. Spec 009 / Retro 010 native iOS speed, silent hero video, ArtworkCache & 120Hz lyrics invariants.
    const heroVideoSrc = await readFile(
      "apps/ios/HumApp/Views/Library/ArtistHeroVideoView.swift",
      "utf8",
    );
    const heroVideoCodeOnly = heroVideoSrc
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    if (/\bAVAudioSession\b/.test(heroVideoCodeOnly)) {
      errors.push(
        "apps/ios/HumApp/Views/Library/ArtistHeroVideoView.swift: muted hero video MUST NEVER touch or configure AVAudioSession",
      );
    }
    for (const required of [
      "isMuted = true",
      "volume = 0",
      "allowsExternalPlayback = false",
      "audiovisualBackgroundPlaybackPolicy = .pauses",
      "disableAllAudioTracks",
    ]) {
      if (!heroVideoCodeOnly.includes(required)) {
        errors.push(
          `apps/ios/HumApp/Views/Library/ArtistHeroVideoView.swift: missing silent-video isolation guard "${required}"`,
        );
      }
    }

    const lyricsViewSrc = await readFile(
      "apps/ios/HumApp/Views/NowPlaying/NowPlayingLyricsView.swift",
      "utf8",
    );
    if (
      !lyricsViewSrc.includes("scenePhase != .active") ||
      !lyricsViewSrc.includes("!audioEngine.isPlaying") ||
      !lyricsViewSrc.includes("!isVisible")
    ) {
      errors.push(
        "apps/ios/HumApp/Views/NowPlaying/NowPlayingLyricsView.swift: TimelineView must pause when !audioEngine.isPlaying, !isVisible, or scenePhase != .active",
      );
    }
    if (/\bLazyVStack\b/.test(lyricsViewSrc)) {
      errors.push(
        "apps/ios/HumApp/Views/NowPlaying/NowPlayingLyricsView.swift: synced lyrics must use eager VStack (not LazyVStack) so ScrollViewReader centering never jumps",
      );
    }

    const artworkCacheSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Cache/ArtworkCache.swift",
      "utf8",
    );
    if (
      !artworkCacheSrc.includes("CGImageSourceCreateThumbnailAtIndex") ||
      !artworkCacheSrc.includes("totalCostLimit")
    ) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Cache/ArtworkCache.swift: must use ImageIO CGImageSourceCreateThumbnailAtIndex downsampling and bounded NSCache totalCostLimit",
      );
    }

    const lyricsVmSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Lyrics/LyricsViewModel.swift",
      "utf8",
    );
    if (!/nonisolated\s+static\s+func\s+clampSyncOffsetMs\b/.test(lyricsVmSrc)) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Lyrics/LyricsViewModel.swift: clampSyncOffsetMs must be nonisolated for Swift 6 strict concurrency actor callers",
      );
    }

    // 6. Spec 010 / Retro 011 native iOS AVAudioEngine progressive streamer, DSP peak limiter, Vision focal framing, and static MeshGradient poster invariants.
    const progressiveReaderSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Audio/ProgressiveAudioStreamReader.swift",
      "utf8",
    );
    for (const required of [
      "isExcludedFromBackup = true",
      "purgeAllTemporarySpoolFiles",
      "X-Hum-Audio-Variant",
      "maxLiveUnspooledBytes",
      "Accept-Encoding",
    ]) {
      if (!progressiveReaderSrc.includes(required)) {
        errors.push(
          `apps/ios/Packages/HumKit/Sources/HumKit/Audio/ProgressiveAudioStreamReader.swift: missing required v10 streaming safety guard "${required}"`,
        );
      }
    }
    if (
      /if\s+expectedVariant\s*==\s*\.clean\s*,\s*let\s+headerVariant\b/.test(progressiveReaderSrc)
    ) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Audio/ProgressiveAudioStreamReader.swift: X-Hum-Audio-Variant verification on .clean streams must fail closed on missing headers (do not gate behind `let headerVariant`)",
      );
    }

    const dspGraphSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Audio/HumAudioDSPGraph.swift",
      "utf8",
    );
    for (const required of [
      "kAudioUnitSubType_DynamicsProcessor",
      "safetyLimiterThresholdDb",
      "rebuildAfterMediaServicesReset",
      "AVAudioEngineConfigurationChange",
    ]) {
      if (!dspGraphSrc.includes(required)) {
        errors.push(
          `apps/ios/Packages/HumKit/Sources/HumKit/Audio/HumAudioDSPGraph.swift: missing required DSP limiter or lifecycle recovery guard "${required}"`,
        );
      }
    }

    const avEngineBackendSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Audio/AVAudioEngineBackend.swift",
      "utf8",
    );
    if (
      !avEngineBackendSrc.includes("descriptor.source.isPlayable") ||
      !avEngineBackendSrc.includes("purgeAllTemporarySpoolFiles")
    ) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Audio/AVAudioEngineBackend.swift: must enforce fail-closed descriptor.source.isPlayable check and purgeAllTemporarySpoolFiles() cleanup",
      );
    }

    const focalDetectorSrc = await readFile(
      "apps/ios/Packages/HumKit/Sources/HumKit/Cache/HeroFocalPointDetector.swift",
      "utf8",
    );
    if (
      !focalDetectorSrc.includes("Task.detached") ||
      !focalDetectorSrc.includes("NSCache") ||
      !focalDetectorSrc.includes("countLimit") ||
      !focalDetectorSrc.includes("VNDetectFaceRectanglesRequest")
    ) {
      errors.push(
        "apps/ios/Packages/HumKit/Sources/HumKit/Cache/HeroFocalPointDetector.swift: Vision face detection must run off-main-thread via Task.detached and cache into a bounded NSCache (countLimit)",
      );
    }

    const posterCardSrc = await readFile(
      "apps/ios/HumApp/Views/Components/EditorialPosterCardView.swift",
      "utf8",
    );
    if (!/nonisolated\s+static\s+func\s+formatArtistRoster\b/.test(posterCardSrc)) {
      errors.push(
        "apps/ios/HumApp/Views/Components/EditorialPosterCardView.swift: formatArtistRoster must be nonisolated for Swift 6 strict concurrency",
      );
    }
    if (/\b(?:repeatForever|TimelineView)\b/.test(posterCardSrc)) {
      errors.push(
        "apps/ios/HumApp/Views/Components/EditorialPosterCardView.swift: poster MeshGradient artwork must stay static (no repeatForever/TimelineView) for locked 120fps scrolling",
      );
    }
  } catch (err) {
    errors.push(
      `Native iOS guardrail check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return swiftFiles.length;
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
          checkWebAppRuntimeDiscipline(relPosixPath, sourceFile, errors);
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
  await checkCrossRuntimeCleanAudioContracts(errors);
  const swiftCount = await checkIosNativeInvariants(errors);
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
    `arch:check passed (${checkedCount} TS files, ${cssCount} CSS files, ${swiftCount} Swift files: no deep imports, no raw SELECT *, canonical glossary terms, clean consumer copy, <ContentRatingBadge> containment, iOS PWA & native iOS/CarPlay guards, routing/Escape/state-updater discipline, CSS manifest parity, cross-runtime clean-audio/gitignore contracts, within file-size ceilings).`,
  );
}

await main();
