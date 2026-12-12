-- Owner-only reconciliation; execute transactionally after a read-only review.
-- Native migration identity pins this artifact to Production.
DO $preflight$
DECLARE actual text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
    WHERE version='20261114225146' AND name='047_credential_bearing_draft_deletion') THEN
    RAISE EXCEPTION 'Unexpected target or missing native 047 history; stop';
  END IF;
  SELECT regexp_replace(prosrc, '[[:space:]]', '', 'g') INTO actual
    FROM pg_proc WHERE oid='registration_private.draft_delete_complete(uuid,uuid)'::regprocedure;
  IF actual IS NULL OR actual NOT IN ('DECLAREidentity_hashtext;BEGINPERFORM1FROMpublic.applicant_sessionsWHEREapplication_id=appFORUPDATE;SELECTnational_id_hashINTOidentity_hashFROMpublic.trainee_applicationsWHEREid=appANDdeletion_requested_atISNOTNULLFORUPDATE;IFNOTFOUNDTHENRAISEEXCEPTION''Draftisnotfrozenfordeletion''USINGERRCODE=''23514'';ENDIF;PERFORM1FROMpublic.registration_draft_deletionsWHEREapplication_id=appANDstatus=''PROCESSING''ANDclaim_id=claimANDlease_until>now()FORUPDATE;IFNOTFOUNDTHENRAISEEXCEPTION''Deletionleaseexpired''USINGERRCODE=''23514'';ENDIF;PERFORMregistration_private.assert_unsubmitted_draft(app);PERFORMpg_advisory_xact_lock(hashtextextended(''application-identity:''||identity_hash,0));IFEXISTS(SELECT1FROMstorage.objectsWHEREbucket_id=''trainee-documents''ANDnameLIKE''registration/application/''||app::text||''/%'')THENRAISEEXCEPTION''Storagecleanupisincomplete''USINGERRCODE=''23514'';ENDIF;UPDATEpublic.registration_draft_deletionsSETpurge_xid=txid_current()WHEREapplication_id=app;DELETEFROMpublic.applicant_sessionsWHEREapplication_id=app;DELETEFROMpublic.trainee_application_evidenceWHEREapplication_id=app;DELETEFROMpublic.trainee_application_eventsWHEREapplication_id=app;--Deleteonlyapplicant-owneddependencies,leavinguserrecoveryand--approvedorhistoricalregistrationrecordsundertheirexistingprotections.DELETEFROMpublic.password_reset_challengesWHEREapplication_id=appANDuser_idISNULL;DELETEFROMpublic.password_recovery_bindingsWHEREapplication_id=appANDuser_idISNULL;DELETEFROMpublic.application_credentialsWHEREapplication_id=app;DELETEFROMpublic.trainee_applicationsWHEREid=app;UPDATEpublic.registration_draft_deletionsSETstatus=''COMPLETE'',completed_at=now(),claim_id=NULL,lease_until=NULL,purge_xid=NULLWHEREapplication_id=app;END') THEN
    RAISE EXCEPTION 'Unrecognized deletion function; do not reconcile or replace';
  END IF;
END $preflight$;

-- The live Production function already has the complete safeguarded definition.
-- Ledger-only reconciliation: no CREATE OR REPLACE and no application-row changes.
DO $history$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename='042_draft_deletion_password_dependencies.sql') THEN
   RAISE EXCEPTION 'Expected Production 042 ledger entry is absent; stop';
 END IF;
END $history$;
INSERT INTO public.schema_migrations(filename) VALUES
 ('047_credential_bearing_draft_deletion.sql') ON CONFLICT (filename) DO NOTHING;
