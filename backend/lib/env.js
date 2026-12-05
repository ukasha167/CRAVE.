const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const BACKEND_ROOT = path.resolve(__dirname, '..');

/**
 * Load env files in priority order without overriding process.env values
 * injected by the host (for example Vercel deployment environment variables).
 */
function loadEnv() {
  for (const name of ['.env.local', '.env.development.local', '.env']) {
    const filePath = path.join(BACKEND_ROOT, name);
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, quiet: true });
    }
  }
}

module.exports = { loadEnv };
