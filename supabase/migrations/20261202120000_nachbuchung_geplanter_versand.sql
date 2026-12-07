-- Geplanter Versand für Nachbuchungs-Anfragen
--
-- Verwaltung/Admin/Vertrieb können eine Anfrage terminlich vorplanen:
-- Die Zeile wird mit status 'geplant' und scheduled_for angelegt, ohne dass
-- eine E-Mail rausgeht (token_hash enthält nur einen ungenutzten Platzhalter-
-- Hash; der echte Token wird erst beim Versand erzeugt).
--
-- Ein pg_cron-Job ruft täglich um 08:00 (Europe/Berlin) die Edge-Function
-- nachbuchung-versand auf. Sie versendet alle fälligen Anfragen
-- (scheduled_for <= now()) und setzt status auf 'ausstehend' — ab dort läuft
-- alles im normalen Weg weiter (Erinnerung, Antwort, Abschluss).

alter table public.nachbuchungen
  add column if not exists scheduled_for timestamptz;

alter table public.nachbuchungen
  drop constraint if exists nachbuchungen_status_check;
alter table public.nachbuchungen
  add constraint nachbuchungen_status_check
  check (status in ('ausstehend', 'beantwortet', 'geplant'));

create index if not exists nachbuchungen_scheduled_idx
  on public.nachbuchungen (scheduled_for)
  where status = 'geplant';

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function trigger_nachbuchung_versand()
returns void
language plpgsql
security definer
as $$
declare
  request_id int;
begin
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

select cron.unschedule('nachbuchung-versand-daily')
where exists (
  select 1 from cron.job where jobname = 'nachbuchung-versand-daily'
);

-- pg_cron interpretiert Cron-Ausdrücke hier in UTC (kein Timezone-Argument
-- verfügbar). 07:00 UTC entspricht 08:00 Europe/Berlin (Winter). Im Sommer
-- (CEST) wäre 08:00 Berlin = 06:00 UTC – dann versendet der Job eine Stunde
-- später. Bewusst auf 07:00 UTC gesetzt.
select cron.schedule(
  'nachbuchung-versand-daily',
  '0 7 * * *',
  'select trigger_nachbuchung_versand();'
);

comment on function trigger_nachbuchung_versand() is
  'Ruft die Edge Function nachbuchung-versand täglich um 08:00 (Europe/Berlin) auf und versendet fällige geplante Anfragen.';
