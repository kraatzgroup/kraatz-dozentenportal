// Edge-Function: Dozent kann bei abgelaufenem Token selbst einen neuen Link anfordern.
// Öffentlich aufrufbar, aber ohne Rückmeldung darüber, ob bzw. an welche E-Mail
// tatsächlich versendet wurde.
console.log('🚀 nachbuchung-link-anfordern edge function loaded');

import { createClient } from 'npm:@supabase/supabase-js@2';
import { deliverNachbuchungAnfrage } from '../_shared/nachbuchung-deliver.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

async function sha256(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Supabase environment incomplete' }, 500);

  try {
    const body = await req.json();
    const token = (body?.token as string | undefined)?.trim();
    if (!token) return json({ ok: true });

    const tokenHash = await sha256(token);
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const { data: row, error: rowError } = await supabase
      .from('nachbuchungen')
      .select('id, teilnehmer_name, teilnehmer_tn_nummer, dozent_id, rechtsgebiet, status, expires_at, nachbuchung_zustande')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (rowError) console.error('❌ Anfrage konnte nicht geladen werden:', rowError);

    const isExpired = !!row?.expires_at && new Date(row.expires_at).getTime() < Date.now();
    const canRequestNewLink = !!row && isExpired && row.status !== 'beantwortet' && row.nachbuchung_zustande === null;

    if (canRequestNewLink) {
      const { data: dozent, error: dozentError } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('id', row.dozent_id)
        .maybeSingle();

      if (dozentError) console.error('❌ Dozent konnte nicht geladen werden:', dozentError);

      if (dozent?.email) {
        const emailSent = await deliverNachbuchungAnfrage({
          supabase,
          edgeFunction: 'nachbuchung-link-anfordern',
          nachbuchungId: row.id,
          dozent: { full_name: dozent.full_name, email: dozent.email },
          teilnehmerName: row.teilnehmer_name,
          teilnehmerTnNummer: row.teilnehmer_tn_nummer,
          rechtsgebiet: row.rechtsgebiet,
          notifyBodyText: `Der Dozent hat über einen abgelaufenen Link selbst einen neuen Link für <strong>${row.teilnehmer_name}</strong> angefordert.`,
        });
        if (!emailSent) console.error('❌ Neuer Link konnte nicht versendet werden:', row.id);
      }
    }

    return json({ ok: true });
  } catch (error) {
    console.error('❌ Error:', error);
    return json({ ok: false, error: error instanceof Error ? error.message : 'Unknown error' }, 500);
  }
});
