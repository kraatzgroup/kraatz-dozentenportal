-- Geplanten Nachbuchungsversand auf 10:00 Uhr Europe/Berlin verlegen.
--
-- pg_cron plant in UTC. Damit der Versand sowohl während CET als auch CEST
-- um 10:00 Uhr deutscher Zeit läuft, wird der Job um 08:00 und 09:00 UTC
-- eingeplant. Die Trigger-Funktion führt den Versand nur aus, wenn es in
-- Berlin gerade 10 Uhr ist.

create or replace function trigger_nachbuchung_versand()
returns void
language plpgsql
security definer
as $$
declare
  request_id int;
begin
  if extract(hour from (now() at time zone 'Europe/Berlin')) <> 10 then
    return;
  end if;

  select
    net.http_post(
      url := 'https://gkkveloqajxghhflkfru.supabase.co/functions/v1/nachbuchung-versand',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body := '{}'::jsonb
    ) into request_id;

  raise notice 'Triggered nachbuchung-versand via Edge Function. Request ID: %', request_id;
exception
  when others then
    raise warning 'Error in trigger_nachbuchung_versand: %', sqlerrm;
end;
$$;

comment on function trigger_nachbuchung_versand() is
  'Ruft die Edge Function nachbuchung-versand täglich um 10:00 Europe/Berlin auf (geplant 08:00 und 09:00 UTC, Ausführung nur um 10 Uhr Berlin) und versendet fällige geplante Anfragen.';

select cron.unschedule('nachbuchung-versand-daily')
where exists (
  select 1 from cron.job where jobname = 'nachbuchung-versand-daily'
);

select cron.schedule(
  'nachbuchung-versand-daily',
  '0 8,9 * * *',
  $$select trigger_nachbuchung_versand();$$
);
