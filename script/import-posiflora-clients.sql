\set ON_ERROR_STOP on
\set VERBOSITY terse
BEGIN;
SET LOCAL search_path TO @SCHEMA@, pg_catalog;
SET LOCAL lock_timeout='10s';
SELECT pg_advisory_xact_lock(hashtextextended(current_schema()||':commerce',0));
LOCK TABLE clients IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE incoming(source_order bigint GENERATED ALWAYS AS IDENTITY, phone text PRIMARY KEY, name text NOT NULL, points bigint CHECK(points>=0)) ON COMMIT DROP;
\copy incoming(phone,name,points) FROM stdin WITH (FORMAT csv)
@DATA@
\.
DO $guard$
BEGIN
 IF EXISTS(SELECT FROM operations WHERE name LIKE 'posiflora-clients:%' AND name NOT IN ('@MARKER@','@ORIGINAL_MARKER@')) THEN
   RAISE EXCEPTION 'A different client snapshot has already been imported';
 END IF;
END $guard$;
SELECT '@SCHEMA@'='dev' AND EXISTS(SELECT FROM operations WHERE name='@ORIGINAL_MARKER@') AS restore_contacts \gset
\if :restore_contacts
CREATE TEMP TABLE old_cards ON COMMIT DROP AS
 SELECT c.id,i.phone,i.name,i.points
 FROM incoming i
 CROSS JOIN LATERAL (SELECT lpad(i.source_order::text,greatest(4,length(i.source_order::text)),'0') AS suffix) n
 JOIN clients c ON c.phone='7000008'||n.suffix AND c.name='Клиент переноса '||n.suffix;
DO $restore$
BEGIN
 IF EXISTS(SELECT FROM operations WHERE name='@MARKER@')
    OR (SELECT count(*) FROM old_cards)<>(SELECT count(*) FROM incoming)
    OR EXISTS(SELECT FROM old_cards o JOIN clients c ON c.phone=o.phone)
    OR EXISTS(SELECT FROM old_cards o LEFT JOIN bonus_journal j ON j.client_id=o.id AND j.kind='opening_balance'
              WHERE o.points<>coalesce(j.amount,0)) THEN
   RAISE EXCEPTION 'Cannot safely identify all legacy development cards or a source phone is already in use';
 END IF;
END $restore$;
UPDATE clients c SET name=o.name,phone=o.phone FROM old_cards o WHERE c.id=o.id;
DO $restored$
BEGIN
 IF EXISTS(SELECT FROM old_cards o LEFT JOIN clients c ON c.id=o.id
           WHERE c.phone IS DISTINCT FROM o.phone OR c.name IS DISTINCT FROM o.name) THEN
   RAISE EXCEPTION 'Restored contacts differ from source';
 END IF;
END $restored$;
UPDATE operations SET name='@MARKER@' WHERE name='@ORIGINAL_MARKER@';
\endif
SELECT NOT EXISTS(SELECT FROM operations WHERE name='@MARKER@') AS fresh \gset
SELECT '@SCHEMA@' AS env, count(*) AS incoming_clients, count(c.id) AS existing_matches, sum(i.points) AS source_points
 FROM incoming i LEFT JOIN clients c USING(phone);
\if :fresh
DO $guard$
BEGIN
 IF EXISTS(SELECT FROM loyalty_settings WHERE expiry_days IS NOT NULL) THEN
   RAISE EXCEPTION 'Expiry is enabled. Agree on the expiry date for opening balances first';
 END IF;
 IF EXISTS(SELECT FROM incoming JOIN clients c USING(phone)
           WHERE c.debt<>0 OR EXISTS(SELECT FROM bonus_journal WHERE client_id=c.id)
             OR EXISTS(SELECT FROM bonus_lots WHERE client_id=c.id)) THEN
   RAISE EXCEPTION 'Existing loyalty activity on a matched card requires reconciliation';
 END IF;
END $guard$;
INSERT INTO clients(phone,name) SELECT phone,name FROM incoming ON CONFLICT(phone) DO NOTHING;
INSERT INTO bonus_lots(client_id,remaining)
 SELECT c.id,i.points FROM incoming i JOIN clients c USING(phone) WHERE i.points>0;
INSERT INTO bonus_journal(client_id,kind,amount)
 SELECT c.id,'opening_balance',i.points FROM incoming i JOIN clients c USING(phone) WHERE i.points>0;
INSERT INTO operations(name,last_success) VALUES('@MARKER@',now());
DO $balances$
BEGIN
 IF EXISTS(SELECT FROM incoming i JOIN clients c USING(phone) WHERE i.points <>
    (SELECT coalesce(sum(remaining),0) FROM bonus_lots WHERE client_id=c.id AND earned_sale IS NULL)) THEN
   RAISE EXCEPTION 'Opening lots differ from the source';
 END IF;
END $balances$;
\endif
DO $verify$
BEGIN
 IF EXISTS(SELECT FROM incoming i LEFT JOIN clients c USING(phone)
           LEFT JOIN bonus_journal j ON j.client_id=c.id AND j.kind='opening_balance'
           WHERE c.id IS NULL OR coalesce(j.amount,0)<>i.points OR j.sale_id IS NOT NULL) THEN
   RAISE EXCEPTION 'Saved clients or posted opening balances differ from the source';
 END IF;
END $verify$;
SELECT '@SCHEMA@' AS env, count(*) AS verified_clients, count(j.id) AS credited_clients, sum(j.amount) AS posted_points
 FROM incoming i JOIN clients c USING(phone) LEFT JOIN bonus_journal j ON j.client_id=c.id AND j.kind='opening_balance';
@FINISH@
