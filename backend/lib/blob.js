const path = require('path');
const { put, del } = require('@vercel/blob');

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
};

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

const ALLOWED_MIME_TYPES = new Set(Object.keys(EXT_BY_MIME));
const BLOB_HOST_SUFFIX = '.blob.vercel-storage.com';

/** Convert text or a filename into a clean lowercase URL slug. */
function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'image';
}

/** Upload an image buffer to public Vercel Blob storage and return its CDN metadata. */
async function uploadImage({
  buffer,
  filename = 'image.png',
  contentType,
  folder = 'menu',
}) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token && !process.env.VERCEL_OIDC_TOKEN) {
    throw new Error('BLOB_READ_WRITE_TOKEN is not configured');
  }

  const rawExt = path.extname(filename);
  const normalizedExt = rawExt.toLowerCase();
  const resolvedMime =
    (contentType && ALLOWED_MIME_TYPES.has(contentType) ? contentType : null) ||
    MIME_BY_EXT[normalizedExt];

  if (!resolvedMime) {
    throw new Error('Unsupported image format. Use PNG, JPG, WEBP, GIF, or AVIF.');
  }

  const baseName = slugify(path.basename(filename, rawExt));
  const ext = EXT_BY_MIME[resolvedMime];
  const pathname = `${folder}/${baseName}${ext}`;

  const options = {
    access: 'public',
    addRandomSuffix: true,
    contentType: resolvedMime,
  };
  if (token) {
    options.token = token;
  }

  return put(pathname, buffer, options);
}

/** Delete an older Vercel Blob asset if its URL belongs to a managed Blob store. */
async function deleteBlobByUrl(url) {
  if (typeof url !== 'string' || !url.includes(BLOB_HOST_SUFFIX)) {
    return;
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token && !process.env.VERCEL_OIDC_TOKEN) {
    return;
  }
  try {
    await del(url, token ? { token } : undefined);
  } catch (err) {
    console.warn('Skipped deleting previous blob:', err.message);
  }
}

module.exports = {
  ALLOWED_MIME_TYPES,
  MIME_BY_EXT,
  slugify,
  uploadImage,
  deleteBlobByUrl,
};
