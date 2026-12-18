import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const WORKSPACE_ROOTS = ["packages", "apps"];
const IMPORT_PATTERN =
  /(?:from\s+["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|require\s*\(\s*["']([^"']+)["']\s*\))/g;

async function collectTsFiles(dirPath) {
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
      files.push(...(await collectTsFiles(fullPath)));
    } else if (entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function toPackageName(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("node:")) {
    return null;
  }
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split("/")[0] ?? null;
}

async function main() {
  const errors = [];

  for (const rootDir of WORKSPACE_ROOTS) {
    const entries = await readdir(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const pkgDir = path.join(rootDir, entry.name);
      const pkgJsonPath = path.join(pkgDir, "package.json");
      let pkgJson;
      try {
        pkgJson = JSON.parse(await readFile(pkgJsonPath, "utf8"));
      } catch {
        continue;
      }

      const declaredDeps = Object.keys(pkgJson.dependencies ?? {});
      if (declaredDeps.length === 0) {
        continue;
      }

      const srcFiles = await collectTsFiles(path.join(pkgDir, "src"));
      const usedPackages = new Set();

      for (const filePath of srcFiles) {
        const content = await readFile(filePath, "utf8");
        for (const match of content.matchAll(IMPORT_PATTERN)) {
          const specifier = match[1] ?? match[2] ?? match[3];
          if (!specifier) {
            continue;
          }
          const pkgName = toPackageName(specifier);
          if (pkgName) {
            usedPackages.add(pkgName);
          }
        }
      }

      for (const dep of declaredDeps) {
        if (!usedPackages.has(dep)) {
          errors.push(`${pkgJson.name ?? pkgDir}: unused dependency "${dep}" in ${pkgJsonPath}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error("Unused workspace dependencies detected:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log("All workspace package dependencies are in use.");
}

await main();
