import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.sql',
  '.txt',
  '.md',
  '.svg',
  '.yml',
  '.yaml'
]);

function walkFiles(dirPath) {
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function assertZeroDisallowedTerms(distDir) {
  const forbidden = new RegExp(['s', 'd', 'e', 't'].join(''), 'i');
  const matches = [];
  for (const filePath of walkFiles(distDir)) {
    const ext = path.extname(filePath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const content = fs.readFileSync(filePath, 'utf-8');
    if (forbidden.test(content)) {
      matches.push(path.relative(distDir, filePath));
    }
  }
  if (matches.length > 0) {
    throw new Error(`Disallowed role term detected in static build output: ${matches.join(', ')}`);
  }
}

export function buildPages(customDistDir) {
  const distDir = customDistDir
    ? path.resolve(ROOT_DIR, customDistDir)
    : path.join(ROOT_DIR, 'dist-pages');

  const publicDir = path.join(ROOT_DIR, 'public');
  const dataDir = path.join(ROOT_DIR, 'data');
  const dbDir = path.join(ROOT_DIR, 'db');
  const sqlJsDistDir = path.join(ROOT_DIR, 'node_modules', 'sql.js', 'dist');

  if (!fs.existsSync(publicDir)) {
    throw new Error(`Missing public directory at ${publicDir}`);
  }
  if (!fs.existsSync(sqlJsDistDir)) {
    throw new Error(`Missing sql.js dist assets at ${sqlJsDistDir}. Run "npm install sql.js" first.`);
  }

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  // 1. Copy public/* -> dist-pages/
  fs.cpSync(publicDir, distDir, { recursive: true });
  const publicFiles = walkFiles(publicDir).map((p) => path.relative(publicDir, p));

  // 2. Copy data/*.json (strictly excluding learning_hub.db*) -> dist-pages/data/
  const distDataDir = path.join(distDir, 'data');
  fs.mkdirSync(distDataDir, { recursive: true });
  const dataFiles = [];
  for (const name of fs.readdirSync(dataDir).sort()) {
    if (!name.endsWith('.json')) continue;
    const src = path.join(dataDir, name);
    if (!fs.statSync(src).isFile()) continue;
    fs.copyFileSync(src, path.join(distDataDir, name));
    dataFiles.push(`data/${name}`);
  }

  // 3. Copy db/schema.sql & db/seed.sql -> dist-pages/db/
  const distDbDir = path.join(distDir, 'db');
  fs.mkdirSync(distDbDir, { recursive: true });
  const dbFiles = [];
  for (const sqlFile of ['schema.sql', 'seed.sql']) {
    const src = path.join(dbDir, sqlFile);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required DB file: ${src}`);
    }
    fs.copyFileSync(src, path.join(distDbDir, sqlFile));
    dbFiles.push(`db/${sqlFile}`);
  }

  // 4. Copy sql-wasm.js & sql-wasm.wasm -> dist-pages/vendor/
  const distVendorDir = path.join(distDir, 'vendor');
  fs.mkdirSync(distVendorDir, { recursive: true });
  const vendorFiles = [];
  for (const asset of ['sql-wasm.js', 'sql-wasm.wasm']) {
    const src = path.join(sqlJsDistDir, asset);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing sql.js asset: ${src}`);
    }
    fs.copyFileSync(src, path.join(distVendorDir, asset));
    vendorFiles.push(`vendor/${asset}`);
  }

  // 5. Create .nojekyll in dist-pages/
  fs.writeFileSync(path.join(distDir, '.nojekyll'), '');

  // 6. Verify zero disallowed terms across build outputs
  assertZeroDisallowedTerms(distDir);

  return {
    distDir,
    publicFiles,
    dataFiles,
    dbFiles,
    vendorFiles
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = buildPages();
  console.log(`Built GitHub Pages static bundle at ${result.distDir}`);
  console.log(
    JSON.stringify({
      publicFiles: result.publicFiles.length,
      dataFiles: result.dataFiles,
      dbFiles: result.dbFiles,
      vendorFiles: result.vendorFiles,
      nojekyll: true
    })
  );
}
