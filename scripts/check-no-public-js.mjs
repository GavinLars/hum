import { readdir } from "node:fs/promises";
import path from "node:path";

const PUBLIC_DIR = path.resolve(import.meta.dirname, "..", "apps", "web", "public");
const FORBIDDEN_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);

async function collectFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(fullPath)));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

const files = await collectFiles(PUBLIC_DIR);
const violations = files.filter((filePath) =>
  FORBIDDEN_EXTENSIONS.has(path.extname(filePath).toLowerCase()),
);

if (violations.length > 0) {
  console.error(
    "Found hand-authored JavaScript files under apps/web/public/. Author scripts (such as the Service Worker) in TypeScript under apps/web/src/ and bundle them via Vite:",
  );
  for (const filePath of violations) {
    console.error(`  - ${path.relative(process.cwd(), filePath)}`);
  }
  process.exit(1);
}

console.log("public:check passed (no unchecked JS files in apps/web/public).");
