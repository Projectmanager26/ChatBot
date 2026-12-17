const { createClient } = require('@supabase/supabase-js');

let client = null;

function getSupabase() {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables.');
  }
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  return client;
}

async function getSettings() {
  const sb = getSupabase();
  const { data, error } = await sb.from('bot_settings').select('*').eq('id', 1).single();
  if (error) throw new Error('Database not initialized. Run supabase_schema.sql in Supabase: ' + error.message);
  return data;
}

module.exports = { getSupabase, getSettings };
