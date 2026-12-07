// Edge-Function: Geplante Nachbuchungs-Anfragen (status 'geplant') versenden.
// Wird von pg_cron täglich um 08:00 (Europe/Berlin) aufgerufen, ohne JWT
// (verify_jwt = false). Versendet alle fälligen Anfragen (scheduled_for <= now())
// und setzt sie auf status 'ausstehend' — ab dort gilt der normale Ablauf.
console.log('🚀 nachbuchung-versand edge function loaded');

import { createClient } from 'npm:@supabase/supabase-js@2';
import { deliverNachbuchungAnfrage } from '../_shared/nachbuchung-deliver.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function isPlaceholderEmail(email: string): boolean {
  return /^dozent\d+@kraatz-group\.de$/i.test(email.trim());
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

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  try {
    console.log(`⏰ [nachbuchung-versand] Start (now=${new Date().toISOString()})`);
    const { data: rows, error } = await supabase
      .from('nachbuchungen')
      .select('id, teilnehmer_name, teilnehmer_tn_nummer, dozent_id, rechtsgebiet, scheduled_for')
      .eq('status', 'geplant')
      .lte('scheduled_for', new Date().toISOString())
      .order('scheduled_for', { ascending: true });

    if (error) throw error;
    console.log(`⏰ [nachbuchung-versand] ${rows?.length ?? 0} fällige geplante Anfrage(n) gefunden`);

    let sent = 0;
    let skipped = 0;

    for (const row of rows || []) {
      const { data: dozent } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('id', row.dozent_id)
        .maybeSingle();

      // Ohne gültige Dozenten-E-Mail bleibt die Anfrage 'geplant' und taucht
      // überfällig in der Pipeline-Liste auf, bis die Adresse korrigiert ist.
      if (!dozent || !dozent.email || isPlaceholderEmail(dozent.email)) {
        console.error(`⚠️ Übersprungen ${row.id}: Dozent nicht gefunden oder ohne gültige E-Mail`);
        skipped++;
        continue;
      }

      const teilnehmerLabel = [row.teilnehmer_name, row.teilnehmer_tn_nummer].filter(Boolean).join(' · ');
      const ok = await deliverNachbuchungAnfrage({
        supabase,
        edgeFunction: 'nachbuchung-versand',
        nachbuchungId: row.id,
        dozent,
        teilnehmerName: row.teilnehmer_name || '',
        teilnehmerTnNummer: row.teilnehmer_tn_nummer,
        rechtsgebiet: row.rechtsgebiet,
        notifyBodyText: `Die geplante Nachbuchungs-Anfrage für <strong>${teilnehmerLabel}</strong> wurde wie geplant an <strong>${dozent.full_name || 'den Dozenten'}</strong> versendet.`,
      });

      if (ok) sent++;
      else skipped++;
    }

    return json({ ok: true, sent, skipped });
  } catch (error) {
    console.error('❌ Error:', error);
    return json({ error: error instanceof Error ? error.message : 'Unknown error' }, 500);
  }
});
