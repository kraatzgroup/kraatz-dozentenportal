// Shared-Helper: Versand einer Nachbuchungs-Anfrage an den Dozenten.
// Wird von nachbuchung-senden (Sofortversand) und nachbuchung-versand
// (geplanter Versand via pg_cron) genutzt.
//
// Ablauf: neuen Einmal-Token erzeugen → Zeile aktualisieren (token_hash,
// expires_at, sent_at, status='ausstehend') → Magic-Link → Mail via Mailgun →
// Notification-Log → konfigurierte Zusatz-Empfänger benachrichtigen.

import { logNotification } from './notification-log.ts';
import { notifyNachbuchungRecipients } from './nachbuchung-notify.ts';

const PORTAL_URL = 'https://portal.kraatz-group.de';
const TOKEN_TTL_DAYS = 14;
const MAILGUN_DOMAIN = 'kraatz-group.de';
const SENDER = 'Kraatz Group Portal <postmaster@kraatz-group.de>';

async function sha256(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function generateMagicLink(
  supabase: any,
  email: string,
  rawToken: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.admin.generateLink({
      type: 'magiclink',
      email,
      options: { redirectTo: `${PORTAL_URL}/nachbuchung/${rawToken}` },
    });
    if (error || !data?.properties?.action_link) {
      console.error('❌ Magic-Link-Erzeugung fehlgeschlagen:', error);
      return null;
    }
    return data.properties.action_link as string;
  } catch (err) {
    console.error('❌ Magic-Link-Fehler:', err);
    return null;
  }
}

/**
 * Versendet die Nachbuchungs-Anfrage an den Dozenten.
 * Gibt true zurück, wenn die Mail an Mailgun übergeben wurde.
 */
export async function deliverNachbuchungAnfrage(params: {
  supabase: any;
  /** Name der aufrufenden Edge-Function (für das Notification-Log). */
  edgeFunction: string;
  nachbuchungId: string;
  dozent: { full_name: string | null; email: string };
  teilnehmerName: string;
  teilnehmerTnNummer: string | null;
  rechtsgebiet: string;
  /** Optionaler abweichender Text für die Benachrichtigung an Zusatz-Empfänger. */
  notifyBodyText?: string;
}): Promise<boolean> {
  const {
    supabase,
    edgeFunction,
    nachbuchungId,
    dozent,
    teilnehmerName,
    teilnehmerTnNummer,
    rechtsgebiet,
  } = params;

  const rawToken = crypto.randomUUID();
  const tokenHash = await sha256(rawToken);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const { error: updateError } = await supabase
    .from('nachbuchungen')
    .update({
      token_hash: tokenHash,
      expires_at: expiresAt,
      sent_at: new Date().toISOString(),
      status: 'ausstehend',
    })
    .eq('id', nachbuchungId);

  if (updateError) {
    console.error(`❌ Token-Update fehlgeschlagen für ${nachbuchungId}:`, updateError);
    return false;
  }

  const mailgunApiKey = Deno.env.get('MAILGUN_API_KEY');
  if (!mailgunApiKey) {
    console.error('❌ MAILGUN_API_KEY fehlt – Mail kann nicht versendet werden');
    return false;
  }

  const link = (await generateMagicLink(supabase, dozent.email, rawToken)) || `${PORTAL_URL}/nachbuchung/${rawToken}`;
  const teilnehmerLabel = [teilnehmerName, teilnehmerTnNummer].filter(Boolean).join(' · ');
  const subject = `Nachbuchungsbedarf: ${teilnehmerName}`;

  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff;">
      <div style="background-color: #ffffff; padding: 30px 20px; text-align: center; border-bottom: 1px solid #e9ecef;">
        <img src="https://flgf3.img.bh.d.sendibt3.com/im/sh/vejLekvQvWoH.png?u=7126MWSP0tEIBco8FM04ntiyIRc" alt="Kraatz Group" style="height: 60px; margin: 0 auto; display: block;">
      </div>
      <div style="padding: 30px 20px; background-color: white;">
        <h2 style="color: #333; margin: 0 0 20px 0; font-size: 20px;">Nachbuchungsbedarf</h2>
        <p style="color: #555; font-size: 16px; line-height: 1.6; margin-bottom: 20px;">
          Guten Tag ${dozent.full_name || 'sehr geehrter Dozent, sehr geehrte Dozentin'},
        </p>
        <p style="color: #555; font-size: 16px; line-height: 1.6; margin-bottom: 25px;">
          bei Ihrer Teilnehmerin bzw. Ihrem Teilnehmer <strong>${teilnehmerLabel}</strong>
          besteht möglicherweise Nachbuchungsbedarf im Fachgebiet
          <strong>${rechtsgebiet}</strong>. Bitte geben Sie uns über den folgenden Link eine kurze Rückmeldung.
        </p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${link}" style="display: inline-block; text-decoration: none;">
            <img src="https://gkkveloqajxghhflkfru.supabase.co/storage/v1/object/public/Videos-Portal/ansprache-video-preview.gif" alt="Video-Ansprache ansehen" style="width: 100%; max-width: 480px; height: auto; border-radius: 12px; display: block; margin: 0 auto; box-shadow: 0 4px 12px rgba(0,0,0,0.15);" />
          </a>
        </div>
        <div style="background-color: #e9ecef; padding: 15px; border-radius: 6px; margin: 20px 0; border-left: 4px solid #6c757d;">
          <p style="margin: 0 0 10px 0; color: #495057; font-size: 14px;">
            <strong>Alternative:</strong> Falls der Button nicht funktioniert, kopieren Sie diesen Link:
          </p>
          <div style="background-color: #ffffff; padding: 10px; border-radius: 4px; border: 1px solid #ced4da; word-break: break-all; font-family: monospace; font-size: 12px; color: #495057;">
            ${link}
          </div>
        </div>
        <p style="color: #555; font-size: 14px; line-height: 1.6; margin-bottom: 0;">
          Der Link ist 14 Tage gültig und kann einmalig verwendet werden.
        </p>
      </div>
      <div style="background-color: #f8f9fa; padding: 20px; text-align: center; border-top: 1px solid #e9ecef;">
        <p style="color: #666; font-size: 12px; margin: 5px 0;">Akademie Kraatz GmbH</p>
        <p style="color: #666; font-size: 12px; margin: 5px 0;">Wilmersdorfer Str. 145/146 - 10585 Berlin</p>
        <p style="color: #666; font-size: 12px; margin: 5px 0;">Diese E-Mail wurde automatisch vom Portal gesendet.</p>
      </div>
    </div>`;

  const formData = new FormData();
  formData.append('from', SENDER);
  formData.append('to', dozent.email);
  formData.append('subject', subject);
  formData.append('html', emailHtml);
  formData.append('charset', 'utf-8');

  let emailSent = false;
  try {
    const mailgunResponse = await fetch(`https://api.eu.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${btoa(`api:${mailgunApiKey}`)}` },
      body: formData,
    });
    emailSent = mailgunResponse.ok;
    const mailgunBody = await mailgunResponse.text();
    let providerMessageId: string | undefined;
    if (mailgunResponse.ok) {
      try { providerMessageId = JSON.parse(mailgunBody)?.id; } catch { /* ignore */ }
    } else {
      console.error('❌ Mailgun error:', mailgunBody);
    }
    await logNotification({
      edgeFunction,
      supabaseAdmin: supabase,
      recipientEmail: dozent.email,
      recipientName: dozent.full_name,
      subject,
      sender: SENDER,
      status: emailSent ? 'sent' : 'failed',
      providerMessageId,
      errorMessage: emailSent ? undefined : mailgunBody,
      context: { nachbuchungId, teilnehmerName, rechtsgebiet },
    });
  } catch (mailgunError) {
    console.error('❌ Failed to send email:', mailgunError);
    await logNotification({
      edgeFunction,
      supabaseAdmin: supabase,
      recipientEmail: dozent.email,
      recipientName: dozent.full_name,
      subject,
      sender: SENDER,
      status: 'failed',
      errorMessage: mailgunError instanceof Error ? mailgunError.message : String(mailgunError),
      context: { nachbuchungId, teilnehmerName, rechtsgebiet },
    });
  }

  if (emailSent) {
    await notifyNachbuchungRecipients({
      supabase,
      event: 'send',
      edgeFunction,
      includeAdmins: true,
      details: {
        dozentName: dozent.full_name,
        teilnehmerName,
        teilnehmerTnNummer,
        rechtsgebiet,
        bodyText: params.notifyBodyText
          || `Die Nachbuchungs-Anfrage für <strong>${teilnehmerLabel}</strong> wurde an <strong>${dozent.full_name || 'den Dozenten'}</strong> versendet.`,
      },
    });
  }

  return emailSent;
}
