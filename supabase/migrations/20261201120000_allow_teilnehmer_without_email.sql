-- Allow teilnehmer records without an e-mail address.
-- Teilnehmer ohne Login (z.B. EU-Vorblatt-Import) sollen auch ohne E-Mail
-- angelegt werden können. Teilnehmer mit bestehendem Konto werden weiterhin
-- über profile_id verknüpft.
-- Die Unique-Constraint (email, dozent_id) bleibt bestehen; NULL-Werte
-- gelten in Postgres als verschieden und kollidieren nicht.
ALTER TABLE teilnehmer ALTER COLUMN email DROP NOT NULL;
