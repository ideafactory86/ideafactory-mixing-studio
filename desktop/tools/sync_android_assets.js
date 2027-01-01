const fs = require("fs");
const path = require("path");

const SRC_PUBLIC = path.resolve(__dirname, "..", "public");
const DST_PUBLIC = path.resolve(__dirname, "..", "..", "android", "app", "src", "main", "assets", "public");

const SKIP_REL_PATHS = new Set([]);

function copyTree(srcDir, dstDir, relPrefix = "", stats = { files: 0, bytes: 0, skipped: 0 }) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name.startsWith(".")) {
      stats.skipped += 1;
      continue;
    }
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    const srcPath = path.join(srcDir, ent.name);
    const dstPath = path.join(dstDir, ent.name);
    if (SKIP_REL_PATHS.has(rel.toLowerCase())) {
      stats.skipped += 1;
      continue;
    }
    if (ent.isDirectory()) {
      copyTree(srcPath, dstPath, rel, stats);
    } else if (ent.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      stats.files += 1;
      stats.bytes += fs.statSync(dstPath).size;
    }
  }
  return stats;
}

function main() {
  if (!fs.existsSync(SRC_PUBLIC)) {
    console.error("[SYNC] Source public directory not found:", SRC_PUBLIC);
    process.exit(1);
  }
  if (fs.existsSync(DST_PUBLIC)) {
    fs.rmSync(DST_PUBLIC, { recursive: true, force: true });
  }
  const stats = copyTree(SRC_PUBLIC, DST_PUBLIC);
  console.log(
    `[SYNC] Copied ${stats.files} files (${(stats.bytes / 1024).toFixed(1)} KB, skipped ${stats.skipped}) -> ${DST_PUBLIC}`
  );
}

main();
