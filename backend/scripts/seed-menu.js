const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../lib/env');
const { createPool } = require('../lib/db');
const { MIME_BY_EXT, slugify, uploadImage } = require('../lib/blob');
const { CUSTOM_IMAGES_DIR, findLocalImageForItem } = require('./upload-images');

loadEnv();

const DEFAULT_MENU_ITEMS = [
  {
    name: 'Double Smash Burger',
    description: 'Two seared beef patties, aged cheddar, charred onions, house pickle sauce on toasted brioche.',
    price: 1150,
    category: 'Burgers',
  },
  {
    name: 'Crispy Hot Chicken',
    description: 'Buttermilk fried chicken thigh, Nashville chili oil glaze, crunchy slaw, toasted bun.',
    price: 980,
    category: 'Burgers',
  },
  {
    name: 'Wood-Fired Margherita',
    description: 'Slow-fermented sourdough crust, crushed San Marzano tomato, fior di latte, fresh basil.',
    price: 1550,
    category: 'Pizzas',
  },
  {
    name: 'Smoked Pepperoni Slice Pie',
    description: 'Crisp-edged pepperoni cups, roasted garlic oil, aged mozzarella, oregano finish.',
    price: 1790,
    category: 'Pizzas',
  },
  {
    name: 'Burnt Basque Cheesecake',
    description: 'Caramelized dark top with a velvety molten vanilla bean center.',
    price: 650,
    category: 'Desserts',
  },
  {
    name: 'Dark Chocolate Lava Tart',
    description: '70% single-origin dark chocolate shell with warm flowing ganache and flaky sea salt.',
    price: 590,
    category: 'Desserts',
  },
  {
    name: 'Blood Orange Espresso Tonic',
    description: 'Double espresso poured over chilled tonic water and pressed blood orange.',
    price: 420,
    category: 'Drinks',
  },
  {
    name: 'Fresh Mint Lemonade',
    description: 'Pressed Meyer lemons, crushed garden mint, sparkling mineral water over pebble ice.',
    price: 340,
    category: 'Drinks',
  },
];

async function main() {
  const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Set DATABASE_URL or DATABASE_URL_UNPOOLED before running db:seed');
  }

  const force = process.argv.includes('--force');
  const hasBlobToken = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
  const localFiles = fs.existsSync(CUSTOM_IMAGES_DIR) ? fs.readdirSync(CUSTOM_IMAGES_DIR) : [];

  const pool = createPool(connectionString);
  try {
    const existingRes = await pool.query('SELECT * FROM food_items ORDER BY id ASC');
    const existingByName = new Map(existingRes.rows.map((r) => [r.name.toLowerCase(), r]));

    for (const item of DEFAULT_MENU_ITEMS) {
      const existing = existingByName.get(item.name.toLowerCase());
      const localFile = findLocalImageForItem({ id: existing?.id || 0, name: item.name }, localFiles);

      let imageUrl = existing?.image_url || '';
      const alreadyHosted = imageUrl.includes('.blob.vercel-storage.com');

      if (localFile && hasBlobToken && (!alreadyHosted || force)) {
        const ext = path.extname(localFile).toLowerCase();
        const blob = await uploadImage({
          buffer: fs.readFileSync(localFile),
          filename: `${slugify(item.name)}${ext}`,
          contentType: MIME_BY_EXT[ext],
          folder: 'menu',
        });
        imageUrl = blob.url;
        console.log(`Uploaded image for ${item.name} -> ${imageUrl}`);
      } else if (localFile && !hasBlobToken) {
        console.warn(`Skipping Blob upload for ${item.name}: BLOB_READ_WRITE_TOKEN is not set.`);
      }

      if (!existing) {
        const res = await pool.query(
          'INSERT INTO food_items (name, description, price, category, image_url) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [item.name, item.description, item.price.toFixed(2), item.category, imageUrl || null]
        );
        console.log(`Inserted menu item [${res.rows[0].id}] ${item.name}`);
      } else if (imageUrl && imageUrl !== existing.image_url) {
        await pool.query('UPDATE food_items SET image_url = $1 WHERE id = $2', [imageUrl, existing.id]);
        console.log(`Updated image_url for [${existing.id}] ${item.name}`);
      } else {
        console.log(`Kept existing item [${existing.id}] ${item.name}`);
      }
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('db:seed failed:', err.message);
  process.exit(1);
});
