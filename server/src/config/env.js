import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

// Load configuration before modules that read environment variables at import time.
if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
}
