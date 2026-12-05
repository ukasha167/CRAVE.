const { loadEnv } = require('../lib/env');
const { createPool } = require('../lib/db');

loadEnv();

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : null;
}

const ALLOWED_TABLES = new Set(['food_items', 'users', 'orders', 'order_items']);

async function syncSequence(client, tableName) {
  if (!ALLOWED_TABLES.has(tableName)) {
    throw new Error(`Unsupported table name: ${tableName}`);
  }
  const { rows } = await client.query(`SELECT MAX(id) AS max_id FROM ${tableName}`);
  const maxId = rows[0]?.max_id;
  if (maxId === null || maxId === undefined) {
    await client.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), 1, false)`, [tableName]);
  } else {
    await client.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), $2, true)`, [tableName, maxId]);
  }
}

async function main() {
  const sourceUrl = getArgValue('--from') || process.env.OLD_DATABASE_URL;
  const targetUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  const includeAll = process.argv.includes('--all');

  if (!sourceUrl) {
    throw new Error('Pass --from <old_postgres_url> or set OLD_DATABASE_URL');
  }
  if (!targetUrl) {
    throw new Error('Set DATABASE_URL or DATABASE_URL_UNPOOLED for target Neon DB');
  }
  if (sourceUrl === targetUrl) {
    throw new Error('Source and target database URLs are identical');
  }

  const sourcePool = createPool(sourceUrl);
  const targetPool = createPool(targetUrl);

  try {
    const client = await targetPool.connect();
    try {
      await client.query('BEGIN');

      const foodRes = await sourcePool.query(
        'SELECT id, name, description, price, category, image_url FROM food_items ORDER BY id ASC'
      );
      for (const row of foodRes.rows) {
        await client.query(
          `INSERT INTO food_items (id, name, description, price, category, image_url)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             description = EXCLUDED.description,
             price = EXCLUDED.price,
             category = EXCLUDED.category,
             image_url = EXCLUDED.image_url`,
          [row.id, row.name, row.description, row.price, row.category, row.image_url]
        );
      }
      await syncSequence(client, 'food_items');
      console.log(`Copied ${foodRes.rows.length} food_items.`);

      if (includeAll) {
        const userRes = await sourcePool.query(
          'SELECT id, email, password_hash, created_at FROM users ORDER BY id ASC'
        );
        for (const row of userRes.rows) {
          await client.query(
            `INSERT INTO users (id, email, password_hash, created_at)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING`,
            [row.id, row.email, row.password_hash, row.created_at]
          );
        }
        await syncSequence(client, 'users');

        const orderRes = await sourcePool.query(
          'SELECT id, user_id, total_amount, status, created_at FROM orders ORDER BY id ASC'
        );
        for (const row of orderRes.rows) {
          await client.query(
            `INSERT INTO orders (id, user_id, total_amount, status, created_at)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING`,
            [row.id, row.user_id, row.total_amount, row.status, row.created_at]
          );
        }
        await syncSequence(client, 'orders');

        const orderItemRes = await sourcePool.query(
          'SELECT id, order_id, food_item_id, quantity, price_at_purchase FROM order_items ORDER BY id ASC'
        );
        for (const row of orderItemRes.rows) {
          await client.query(
            `INSERT INTO order_items (id, order_id, food_item_id, quantity, price_at_purchase)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING`,
            [row.id, row.order_id, row.food_item_id, row.quantity, row.price_at_purchase]
          );
        }
        await syncSequence(client, 'order_items');
        console.log(`Copied ${userRes.rows.length} users, ${orderRes.rows.length} orders, ${orderItemRes.rows.length} order_items.`);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await sourcePool.end();
    await targetPool.end();
  }
}

main().catch((err) => {
  console.error('db:migrate failed:', err.message);
  process.exit(1);
});
