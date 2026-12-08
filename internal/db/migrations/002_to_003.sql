\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE schema_version IN EXCLUSIVE MODE;
DO $$ BEGIN
    IF (SELECT version FROM schema_version WHERE singleton) IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Course planning migration requires schema version 2';
    END IF;
END $$;
\ir ../schemas/0019_course_planning.sql
UPDATE schema_version SET version = 3 WHERE singleton;
COMMIT;
