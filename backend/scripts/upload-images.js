const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../lib/env');
const { createPool } = require('../lib/db');
const { MIME_BY_EXT, slugify, uploadImage, deleteBlobByUrl } = require('../lib/blob');

loadEnv();

const CUSTOM_IMAGES_DIR = path.join(__dirname, '..', 'custom-images');

/**
 * Resolve a local image file inside backend/custom-images/ for a menu item ID or name.
 * Accepts files named either "<id>-<anything>.ext", "<id>.ext", or "<slugified-name>.ext".
 */
function findLocalImageForItem(item, files) {
  const itemSlug = slugify(item.name);
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (!MIME_BY_EXT[ext]) continue;
    const stem = path.basename(file, path.extname(file));
    const lowerStem = stem.toLowerCase();
    if (
      lowerStem === String(item.id) ||
      lowerStem.startsWith(`${item.id}-`) ||
      slugify(stem) === itemSlug
    ) {
      return path.join(CUSTOM_IMAGES_DIR, file);
    }
  }
  return null;
}

/**
 * Match a local filename back to an existing food_items row.
 * Supports "<id>-...", "<id>", or "<slugified-name>".
 */
function matchRowForFile(filename, rows) {
  const stem = path.basename(filename, path.extname(filename));
  const idMatch = stem.match(/^(\d+)(?:-|$)/);
  if (idMatch) {
    const id = Number(idMatch[1]);
    const byId = rows.find((r) => r.id === id);
    if (byId) return byId;
  }
  const fileSlug = slugify(stem);
  return rows.find((r) => slugify(r.name) === fileSlug) || null;
}

async function uploadCustomImages(pool, { targetDir = CUSTOM_IMAGES_DIR, onlyMissing = false } = {}) {
  if (!fs.existsSync(targetDir)) {
    console.log(`No custom-images directory found at ${targetDir}`);
    return { uploaded: 0, skipped: 0, unmatched: [] };
  }

  const files = fs.readdirSync(targetDir).filter((file) => {
    const ext = path.extname(file).toLowerCase();
    return Boolean(MIME_BY_EXT[ext]);
  });

  if (files.length === 0) {
    console.log(`No image files found in ${targetDir}`);
    return { uploaded: 0, skipped: 0, unmatched: [] };
  }

  const { rows } = await pool.query('SELECT id, name, image_url FROM food_items ORDER BY id ASC');
  let uploaded = 0;
  let skipped = 0;
  const unmatched = [];

  for (const file of files) {
    const row = matchRowForFile(file, rows);
    if (!row) {
      unmatched.push(file);
      continue;
    }

    if (onlyMissing && row.image_url && row.image_url.includes('.blob.vercel-storage.com')) {
      skipped += 1;
      continue;
    }

    const fullPath = path.join(targetDir, file);
    const buffer = fs.readFileSync(fullPath);
    const ext = path.extname(file).toLowerCase();
    const blob = await uploadImage({
      buffer,
      filename: `${slugify(row.name)}${ext}`,
      contentType: MIME_BY_EXT[ext],
      folder: 'menu',
    });

    await pool.query('UPDATE food_items SET image_url = $1 WHERE id = $2', [blob.url, row.id]);
    if (row.image_url && row.image_url !== blob.url) {
      await deleteBlobByUrl(row.image_url);
    }
    console.log(`Uploaded [${row.id}] ${row.name} -> ${blob.url}`);
    uploaded += 1;
  }

  if (unmatched.length > 0) {
    console.log('Unmatched files (name files as <id>-<name>.ext or <slug>.ext):', unmatched.join(', '));
  }

  return { uploaded, skipped, unmatched };
}

if (require.main === module) {
  (async () => {
    const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : CUSTOM_IMAGES_DIR;
    const onlyMissing = process.argv.includes('--only-missing');
    const pool = createPool(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL);
    try {
      const summary = await uploadCustomImages(pool, { targetDir, onlyMissing });
      console.log(`Done. Uploaded: ${summary.uploaded}, Skipped: ${summary.skipped}, Unmatched: ${summary.unmatched.length}`);
    } finally {
      await pool.end();
    }
  })().catch((err) => {
    console.error('images:upload failed:', err.message);
    process.exit(1);
  });
}

module.exports = { CUSTOM_IMAGES_DIR, findLocalImageForItem, uploadCustomImages };
