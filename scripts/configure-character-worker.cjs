// Idempotent worker configuration. No secret values are printed.
const { createHmac } = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
require('@next/env').loadEnvConfig(process.cwd());
(async () => {
  const url = process.argv[process.argv.indexOf('--url') + 1];
  if (!process.argv.includes('--url') || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(url)) throw new Error('Use --url https://your-production-host');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('Missing service credentials');
  const token = createHmac('sha256', key).update('xvault:character-worker:v1').digest('hex');
  const endpoint = url + '/api/internal/character-worker';
  const probe = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  if (probe.status !== 202) throw new Error('Worker endpoint is not deployed or did not accept authentication; scheduler unchanged');
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const configured = await db.rpc('configure_character_worker', { p_url: endpoint, p_token: token });
  if (configured.error) throw new Error('Worker configuration failed. Apply migration 0051 and enable pg_cron and pg_net first.');
  const health = await db.rpc('character_worker_status');
  if (health.error || health.data?.ready !== true) throw new Error('Worker readiness check failed');
  console.log('Character worker authenticated; schema, extensions and active recovery schedule verified.');
})().catch(() => { console.error('Character worker setup failed. Check deployed endpoint, migration 0051, credentials, and pg_cron/pg_net. No credentials have been printed.'); process.exitCode = 1; });
