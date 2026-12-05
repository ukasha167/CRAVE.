const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const multer = require('multer');
const { loadEnv } = require('./lib/env');
const { createPool } = require('./lib/db');
const {
  ALLOWED_MIME_TYPES,
  slugify,
  uploadImage,
  deleteBlobByUrl,
} = require('./lib/blob');

loadEnv();

const app = express();
app.use(express.json());
app.use(cors());

const pool = createPool();

let menuCache = { data: null, timestamp: 0 };
const CACHE_TTL = 300000; // 5 minutes
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // Stay under Vercel's 4.5 MB request body cap

function invalidateMenuCache() {
  menuCache = { data: null, timestamp: 0 };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      const err = new Error('Unsupported image type. Use PNG, JPG, WEBP, GIF, or AVIF.');
      err.statusCode = 400;
      return cb(err);
    }
    cb(null, true);
  },
});

const verifyToken = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access denied. No token provided.' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
};

const requireAdmin = (req, res, next) => {
  const expected = process.env.ADMIN_KEY;
  if (!expected) {
    return res.status(503).json({ error: 'Admin uploads are not configured' });
  }
  const provided = req.headers['x-admin-key'];
  if (typeof provided !== 'string') {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const expectedBuf = Buffer.from(expected);
  const providedBuf = Buffer.from(provided);
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
};

/** Upload a multipart file to Vercel Blob or validate a provided image URL. */
async function resolveImageUrl(req, folder = 'menu') {
  if (req.file) {
    const blob = await uploadImage({
      buffer: req.file.buffer,
      filename: req.file.originalname,
      contentType: req.file.mimetype,
      folder,
    });
    return blob.url;
  }

  const rawUrl = typeof req.body?.image_url === 'string' ? req.body.image_url.trim() : '';
  if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    return rawUrl;
  }
  return null;
}

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Health check endpoints
app.get('/', (req, res) => {
  res.status(200).json({ ok: true, service: 'crave-api' });
});

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({
      ok: true,
      db: 'connected',
      blobConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.VERCEL_OIDC_TOKEN),
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: 'Database connection failed' });
  }
});

// POST /api/auth/signup
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !emailRegex.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(password, salt);
    const newUser = await pool.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
      [email, hash]
    );
    const token = jwt.sign({ id: newUser.rows[0].id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user: newUser.rows[0] });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    res.status(500).json({ error: 'Server error during signup' });
  }
});

// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid credentials' });

    const user = result.rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) return res.status(401).json({ error: 'Invalid credentials' });

    const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(200).json({ token, user: { id: user.id, email: user.email } });
  } catch (error) {
    res.status(500).json({ error: 'Server error during login' });
  }
});

// GET /api/menu
app.get('/api/menu', async (req, res) => {
  try {
    const now = Date.now();
    if (menuCache.data && (now - menuCache.timestamp < CACHE_TTL)) {
      return res.status(200).json(menuCache.data);
    }

    const result = await pool.query('SELECT * FROM food_items ORDER BY id ASC');
    menuCache.data = result.rows;
    menuCache.timestamp = now;
    res.status(200).json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch menu' });
  }
});

// POST /api/images/upload (admin) - upload a standalone image to Vercel Blob
app.post('/api/images/upload', requireAdmin, upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Image file field "image" is required' });
    }
    const folder = slugify(req.body?.folder || 'menu');
    const blob = await uploadImage({
      buffer: req.file.buffer,
      filename: req.file.originalname,
      contentType: req.file.mimetype,
      folder,
    });
    res.status(201).json({
      url: blob.url,
      pathname: blob.pathname,
      contentType: blob.contentType,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/menu (admin) - create a food item with an uploaded image or URL
app.post('/api/menu', requireAdmin, upload.single('image'), async (req, res, next) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
    const price = Number(req.body?.price);

    if (!name || !category || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: 'Valid name, category, and positive price are required' });
    }

    const imageUrl = await resolveImageUrl(req, 'menu');
    if (!imageUrl) {
      return res.status(400).json({ error: 'Provide an image file upload or a valid image_url' });
    }

    const inserted = await pool.query(
      'INSERT INTO food_items (name, description, price, category, image_url) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [name, description, price.toFixed(2), category, imageUrl]
    );
    invalidateMenuCache();
    res.status(201).json(inserted.rows[0]);
  } catch (error) {
    next(error);
  }
});

// PATCH /api/menu/:id/image (admin) - swap a food item's image in Vercel Blob + Neon
app.patch('/api/menu/:id/image', requireAdmin, upload.single('image'), async (req, res, next) => {
  try {
    const itemId = Number(req.params.id);
    if (!Number.isInteger(itemId) || itemId < 1) {
      return res.status(400).json({ error: 'Valid menu item id is required' });
    }

    const existing = await pool.query('SELECT id, image_url FROM food_items WHERE id = $1', [itemId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }

    const nextImageUrl = await resolveImageUrl(req, 'menu');
    if (!nextImageUrl) {
      return res.status(400).json({ error: 'Provide an image file upload or a valid image_url' });
    }

    const updated = await pool.query(
      'UPDATE food_items SET image_url = $1 WHERE id = $2 RETURNING *',
      [nextImageUrl, itemId]
    );
    await deleteBlobByUrl(existing.rows[0].image_url);
    invalidateMenuCache();
    res.status(200).json(updated.rows[0]);
  } catch (error) {
    next(error);
  }
});

// POST /api/orders
// The client sends only food item ids and quantities. The user comes from the
// JWT and every price comes from food_items, so a client can't set either.
app.post('/api/orders', verifyToken, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const quantities = new Map();
  for (const item of items) {
    const id = Number(item?.id);
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ error: 'Each item needs a valid id and a quantity from 1 to 99' });
    }
    quantities.set(id, (quantities.get(id) || 0) + quantity);
  }
  if (quantities.size === 0) {
    return res.status(400).json({ error: 'Order has no items' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ids = [...quantities.keys()];
    const priced = await client.query(
      'SELECT id, price FROM food_items WHERE id = ANY($1::int[])',
      [ids]
    );
    if (priced.rows.length !== ids.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Order contains an unknown item' });
    }

    // Sum in integer cents; DECIMAL comes back from pg as a string.
    let totalCents = 0;
    for (const row of priced.rows) {
      totalCents += Math.round(Number(row.price) * 100) * quantities.get(row.id);
    }

    const orderResult = await client.query(
      'INSERT INTO orders (user_id, total_amount) VALUES ($1, $2) RETURNING id',
      [req.user.id, (totalCents / 100).toFixed(2)]
    );
    const orderId = orderResult.rows[0].id;
    for (const row of priced.rows) {
      await client.query(
        'INSERT INTO order_items (order_id, food_item_id, quantity, price_at_purchase) VALUES ($1, $2, $3, $4)',
        [orderId, row.id, quantities.get(row.id), row.price]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ message: 'Order placed successfully', orderId });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Transaction failed, order cancelled' });
  } finally {
    client.release();
  }
});

// GET /api/orders/user/:id
app.get('/api/orders/user/:id', verifyToken, async (req, res) => {
  if (String(req.params.id) !== String(req.user.id)) {
    return res.status(403).json({ error: 'You can only view your own orders' });
  }
  try {
    const result = await pool.query(
      `SELECT 
        o.id,
        o.user_id,
        o.total_amount,
        o.status,
        o.created_at,
        COALESCE(
          json_agg(
            json_build_object(
              'id', oi.id,
              'food_item_id', oi.food_item_id,
              'name', f.name,
              'quantity', oi.quantity,
              'price_at_purchase', oi.price_at_purchase,
              'image_url', f.image_url
            ) ORDER BY oi.id ASC
          ) FILTER (WHERE oi.id IS NOT NULL),
          '[]'
        ) AS items
      FROM orders o
      LEFT JOIN order_items oi ON o.id = oi.order_id
      LEFT JOIN food_items f ON oi.food_item_id = f.id
      WHERE o.user_id = $1
      GROUP BY o.id
      ORDER BY o.created_at DESC`,
      [req.params.id]
    );
    res.status(200).json(result.rows);
  } catch (error) {
    console.error('Failed to fetch order history:', error);
    res.status(500).json({ error: 'Failed to fetch order history' });
  }
});

// GET /api/orders/:id
app.get('/api/orders/:id', verifyToken, async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId < 1) {
    return res.status(400).json({ error: 'Valid order id is required' });
  }
  try {
    const result = await pool.query(
      `SELECT 
        o.id,
        o.user_id,
        o.total_amount,
        o.status,
        o.created_at,
        COALESCE(
          json_agg(
            json_build_object(
              'id', oi.id,
              'food_item_id', oi.food_item_id,
              'name', f.name,
              'quantity', oi.quantity,
              'price_at_purchase', oi.price_at_purchase,
              'image_url', f.image_url
            ) ORDER BY oi.id ASC
          ) FILTER (WHERE oi.id IS NOT NULL),
          '[]'
        ) AS items
      FROM orders o
      LEFT JOIN order_items oi ON o.id = oi.order_id
      LEFT JOIN food_items f ON oi.food_item_id = f.id
      WHERE o.id = $1 AND o.user_id = $2
      GROUP BY o.id`,
      [orderId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error('Failed to fetch order:', error);
    res.status(500).json({ error: 'Failed to fetch order' });
  }
});

// PATCH /api/orders/:id/status
app.patch('/api/orders/:id/status', verifyToken, async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId < 1) {
    return res.status(400).json({ error: 'Valid order id is required' });
  }
  try {
    const { status } = req.body;
    if (!status) {
      return res.status(400).json({ error: 'Status is required' });
    }
    const result = await pool.query(
      'UPDATE orders SET status = $1 WHERE id = $2 AND user_id = $3 RETURNING id, status',
      [status, orderId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    res.status(200).json({ message: 'Order status updated', order: result.rows[0] });
  } catch (error) {
    console.error('Failed to update order status:', error);
    res.status(500).json({ error: 'Failed to update order status' });
  }
});

// Keep upload and validation failures as JSON responses
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Image must be 4 MB or smaller'
      : err.message;
    return res.status(status).json({ error: message });
  }
  if (err?.statusCode) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error('Unhandled request error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}

module.exports = app;
