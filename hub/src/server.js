// hub/src/server.js: starts the hub API over HTTPS on the venue LAN, asking every device for its client certificate. Owned by hub.
// Run: npm run start -w hub   (reads ../.env)
import { readFileSync } from 'node:fs';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

const config = loadConfig();
if (!process.env.TLS_CERT || !process.env.TLS_KEY) throw new Error('TLS_CERT and TLS_KEY must name the hub certificate and key files');

// Ask for a client certificate but don't reject unknown ones at TLS level: enrolment needs an unknown certificate,
// and app.js refuses unknown or revoked devices with a clear error instead (design §3, fingerprint pinning, no CA).
const app = buildApp(config, { https: {
  cert: readFileSync(process.env.TLS_CERT), key: readFileSync(process.env.TLS_KEY), requestCert: true, rejectUnauthorized: false } });

await app.listen({ host: '0.0.0.0', port: config.port });
