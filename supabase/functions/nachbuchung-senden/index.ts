// Edge-Function: Nachbuchungs-Anfrage anlegen und E-Mail an den Dozenten senden.
// Aufruf nur durch Verwaltung, Admin oder Vertrieb (Auth-Check).
//
// Optionaler Body-Parameter scheduled_for (ISO-Datum): Die Anfrage wird dann
// mit status 'geplant' angelegt, ohne dass eine Mail rausgeht — der tägliche
// Cron (nachbuchung-versand, 08:00 Europe/Berlin) verschickt sie am gewählten
// Tag. Liegt scheduled_for in der Vergangenheit, wird sofort versendet.
console.log('🚀 nachbuchung-senden edge function loaded');

import { createClient } from 'npm:@supabase/supabase-js@2';
import { deliverNachbuchungAnfrage } from '../_shared/nachbuchung-deliver.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const TOKEN_TTL_DAYS = 14;

async function sha256(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isPlaceholderEmail(email: string): boolean {
  return /^dozent\d+@kraatz-group\.de$/i.test(email.trim());
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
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
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: 'Supabase environment incomplete' }, 500);
  }

  const authHeader = req.headers.get('Authorization');
  const callerToken = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!callerToken) return json({ error: 'Unauthorized' }, 401);

  const authClient = createClient(supabaseUrl, anonKey);
  const {
    data: { user },
    error: authError,
  } = await authClient.auth.getUser(callerToken);
  if (authError || !user) return json({ error: 'Unauthorized' }, 401);

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('role, additional_roles')
    .eq('id', user.id)
    .maybeSingle();

  const roles = new Set([callerProfile?.role, ...(callerProfile?.additional_roles || [])]);
  const isStaff = roles.has('admin') || roles.has('verwaltung') || roles.has('vertrieb');
  if (!isStaff) return json({ error: 'Forbidden' }, 403);

  try {
    const body = await req.json();
    const teilnehmerId = (body?.teilnehmer_id as string | undefined)?.trim();
    const teilnehmerName = (body?.teilnehmer_name as string | undefined)?.trim();
    const teilnehmerTn = (body?.teilnehmer_tn_nummer as string | undefined)?.trim();
    const dozentId = body?.dozent_id as string | undefined;
    const rechtsgebiet = body?.rechtsgebiet as string | undefined;
    const dozentEmail = (body?.dozent_email as string | undefined)?.trim();
    const scheduledForRaw = (body?.scheduled_for as string | undefined)?.trim();

    if (!dozentId || !rechtsgebiet) {
      return json({ error: 'dozent_id und rechtsgebiet sind erforderlich' }, 400);
    }
    if (!teilnehmerId && !teilnehmerName) {
      return json({ error: 'teilnehmer_id oder teilnehmer_name ist erforderlich' }, 400);
    }

    let scheduledFor: Date | null = null;
    if (scheduledForRaw) {
      scheduledFor = new Date(scheduledForRaw);
      if (Number.isNaN(scheduledFor.getTime())) {
        return json({ error: 'Ungültiges Versanddatum (scheduled_for)' }, 400);
      }
    }
    // Nur Termine in der Zukunft werden vorgeplant; liegt der Termin bereits
    // in der Vergangenheit, geht die Mail sofort raus.
    const isScheduled = !!scheduledFor && scheduledFor.getTime() > Date.now();
    console.log(`📅 [nachbuchung-senden] scheduled_for="${scheduledForRaw ?? ''}" → isScheduled=${isScheduled} (now=${new Date().toISOString()})`);

    let finalTeilnehmerId: string | null = null;
    let finalTeilnehmerName = teilnehmerName || '';
    let finalTeilnehmerTn = teilnehmerTn || null;

    if (teilnehmerId) {
      const { data: teilnehmer } = await supabase
        .from('teilnehmer')
        .select('id, name, tn_nummer')
        .eq('id', teilnehmerId)
        .maybeSingle();
      if (!teilnehmer) return json({ error: 'Teilnehmer nicht gefunden' }, 404);
      finalTeilnehmerId = teilnehmer.id;
      finalTeilnehmerName = teilnehmer.name;
      finalTeilnehmerTn = teilnehmer.tn_nummer || null;
    }

    const { data: dozent } = await supabase
      .from('profiles')
      .select('id, full_name, email')
      .eq('id', dozentId)
      .eq('role', 'dozent')
      .maybeSingle();
    if (!dozent || !dozent.email) return json({ error: 'Dozent nicht gefunden oder ohne E-Mail' }, 404);

    let finalDozentEmail = dozent.email;
    if (dozentEmail) {
      if (isPlaceholderEmail(dozentEmail)) {
        return json({ error: 'Bitte korrekte E-Mail-Adresse des Dozenten eingeben' }, 400);
      }
      if (!isValidEmail(dozentEmail)) {
        return json({ error: 'Ungültige E-Mail-Adresse' }, 400);
      }
      if (dozentEmail !== dozent.email) {
        // Stammdaten (profiles) und Auth-E-Mail synchron halten. Bewusst KEINE
        // Welcome-/Passwort-Reset-E-Mail für diesen Nutzer auslösen.
        const { error: emailUpdateError } = await supabase
          .from('profiles')
          .update({ email: dozentEmail })
          .eq('id', dozentId);
        if (emailUpdateError) throw emailUpdateError;

        // email_confirm: true → Supabase sendet KEINE Bestätigungs-/Willkommens-Mail
        const { error: authEmailError } = await supabase.auth.admin.updateUserById(dozentId, { email: dozentEmail, email_confirm: true });
        if (authEmailError) console.error('⚠️ auth.users.email konnte nicht aktualisiert werden:', authEmailError);

        finalDozentEmail = dozentEmail;
      }
    }

    if (isPlaceholderEmail(finalDozentEmail)) {
      return json({ error: 'Bitte korrekte E-Mail-Adresse des Dozenten eingeben' }, 400);
    }

    // Platzhalter-Token: Der zugehörige Raw-Token wird nie verwendet — den
    // echten Token erzeugt deliverNachbuchungAnfrage beim Versand.
    const placeholderHash = await sha256(crypto.randomUUID());
    const placeholderExpires = new Date(
      (isScheduled ? scheduledFor!.getTime() : Date.now()) + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();

    const { data: inserted, error: insertError } = await supabase
      .from('nachbuchungen')
      .insert({
        teilnehmer_id: finalTeilnehmerId,
        teilnehmer_name: finalTeilnehmerName,
        teilnehmer_tn_nummer: finalTeilnehmerTn,
        dozent_id: dozentId,
        rechtsgebiet,
        status: isScheduled ? 'geplant' : 'ausstehend',
        scheduled_for: isScheduled ? scheduledFor!.toISOString() : null,
        token_hash: placeholderHash,
        expires_at: placeholderExpires,
        sent_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (insertError) throw insertError;

    if (isScheduled) {
      return json({ success: true, id: inserted.id, scheduled: true, scheduledFor: scheduledFor!.toISOString() });
    }

    const emailSent = await deliverNachbuchungAnfrage({
      supabase,
      edgeFunction: 'nachbuchung-senden',
      nachbuchungId: inserted.id,
      dozent: { full_name: dozent.full_name, email: finalDozentEmail },
      teilnehmerName: finalTeilnehmerName,
      teilnehmerTnNummer: finalTeilnehmerTn,
      rechtsgebiet,
    });

    return json({ success: true, id: inserted.id, emailSent });
  } catch (error) {
    console.error('❌ Error:', error);
    return json({ error: error instanceof Error ? error.message : 'Unknown error' }, 500);
  }
});
