# CRAVE.

![React Native](https://img.shields.io/badge/React_Native-0.85-61DAFB?logo=react&logoColor=black)
![Expo](https://img.shields.io/badge/Expo-SDK_56-000020?logo=expo&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-r128_in_a_WebView-000000?logo=threedotjs&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-Express_5-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-00E599?logo=postgresql&logoColor=black)
![Vercel](https://img.shields.io/badge/Vercel-Serverless_%2B_Blob-000000?logo=vercel&logoColor=white)

A food ordering app: sign up, browse the menu, fill a cart, check out, and watch a courier ride to you on a 3D city map. Built with a friend, who wrote the backend; I made the app. The design is high-contrast and editorial: ink black, alabaster, and one terracotta accent (`#C45D4A`).

## Screenshots

<table>
  <tr>
    <td align="center"><img src="./screenshots/menu.png" alt="CRAVE menu with custom Blob images" width="200" /><br /><sub><b>Menu</b></sub></td>
    <td align="center"><img src="./screenshots/details.png" alt="CRAVE item details screen" width="200" /><br /><sub><b>Item details</b></sub></td>
    <td align="center"><img src="./screenshots/success.png" alt="CRAVE order confirmation screen" width="200" /><br /><sub><b>Order confirmed</b></sub></td>
    <td align="center"><img src="./screenshots/track.png" alt="CRAVE 3D delivery tracking map" width="200" /><br /><sub><b>Delivery tracking</b></sub></td>
  </tr>
</table>

## What it does

- **Checkout that can't half-happen.** The order and its line items are written in one Postgres transaction (`BEGIN` / `COMMIT` / `ROLLBACK`) on a dedicated pooled client, so a failure leaves no half-written order.
- **History in one query.** Order history and order details come back from a single query with `json_agg` and `json_build_object`, not one query per order.
- **Prices frozen at purchase.** Each line stores `price_at_purchase`, so a later menu price change doesn't rewrite your history.
- **Custom food images in Vercel Blob.** Menu photography lives in public Vercel Blob storage (`@vercel/blob`) instead of external third-party links, with CDN URLs stored in Neon and admin-key-protected upload and swap endpoints (`POST /api/images/upload`, `POST /api/menu`, `PATCH /api/menu/:id/image`) supporting images up to 4 MB.
- **3D delivery map.** A low-poly city in Three.js inside a WebView. The courier follows the shortest path on the road grid (Dijkstra), the HUD shows distance, speed and ETA, and arrival marks the order delivered in the database. The ride is simulated: there is no real GPS.
- **Cart and menu.** Steppers, swipe to delete, skeleton loading cards, and a menu cached for 5 minutes on both the server and the phone, with pull to refresh.
- **State split by concern.** Auth, cart and menu each have their own React context, so a cart change doesn't re-render the menu.

## Stack

- **App:** Expo Router, React Native 0.85, Reanimated, gesture handler, `expo-image`, `react-native-webview` (Android package `com.ukasha167.crave`, `v0.2.0`)
- **API:** Node.js and Express 5 (`backend/server.js`), `pg` pool, `bcryptjs`, JWT (7 days), `multer`, hosted on Vercel (`sin1`, Singapore)
- **Database:** PostgreSQL with 4 tables (`backend/schema.sql`), hosted on Neon (`sin1`, Singapore)
- **Media storage:** Vercel Blob (`@vercel/blob`, `sin1`, Singapore)

## API routes

- `GET /`, `GET /api/health`: service status and Postgres connectivity check
- `POST /api/auth/signup`, `POST /api/auth/login`: account creation and 7-day JWT login
- `GET /api/menu`: cached menu list ordered by `id`
- `POST /api/images/upload`, `POST /api/menu`, `PATCH /api/menu/:id/image`: multipart image upload to Vercel Blob and menu updates (requires `x-admin-key` matching `ADMIN_KEY`)
- `POST /api/orders`, `GET /api/orders/user/:id`, `GET /api/orders/:id`, `PATCH /api/orders/:id/status`: authenticated customer checkout, order history, and delivery tracking

## Run it

### 1. Backend

```bash
git clone https://github.com/ukasha167/CRAVE..git
cd CRAVE./backend
npm install
```

Copy `backend/.env.example` to `backend/.env` (or pull variables from your linked Vercel project with `vercel env pull .env.local`):

```env
DATABASE_URL=postgresql://[user]:[password]@[pooled-host]/[db]?sslmode=require
DATABASE_URL_UNPOOLED=postgresql://[user]:[password]@[direct-host]/[db]?sslmode=require
BLOB_READ_WRITE_TOKEN=your_vercel_blob_token
JWT_SECRET=your_jwt_secret
ADMIN_KEY=your_admin_upload_key
PORT=3000
```

Initialize Neon tables, seed starter menu items, and upload custom images from `backend/custom-images/`:

```bash
npm run db:init
npm run db:seed
npm start
```

Available backend scripts:

- `npm run dev`: run Express locally with file watching (`node --watch server.js`)
- `npm run db:init`: run `backend/schema.sql` using `DATABASE_URL_UNPOOLED` or `DATABASE_URL`
- `npm run db:seed`: insert starter menu items and upload matching images from `backend/custom-images/`
- `npm run images:upload`: upload or replace food item images from `backend/custom-images/` (name files `<id>-<name>.jpg` or `<slug>.jpg`)
- `npm run db:migrate -- --from "<OLD_POSTGRES_URL>"`: copy existing rows from an older Postgres database into Neon (pass `--all` to include users and orders)

### 2. Mobile app

```bash
cd ../frontend
npm install
npx expo start -c
```

To build a standalone Android release APK for 64-bit ARM devices (`arm64-v8a`):

```bash
npx expo prebuild --platform android
cd android
./gradlew assembleRelease --parallel --build-cache -PreactNativeArchitectures=arm64-v8a
```

The app currently points to `https://crave-api-ten-gamma.vercel.app/api`. To point it at your own backend, update `API_URL` in `frontend/src/constants/api.ts`.

## Not done yet

- Tests, and a CI job to run them
- Rate limiting on the API

## Licence

MIT.
