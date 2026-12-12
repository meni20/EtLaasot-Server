-- Owner-only reconciliation; execute transactionally after a read-only review.
-- Native migration identity pins this artifact to DEV.
DO $preflight$
DECLARE actual text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
    WHERE version='20261114190540' AND name='047_credential_bearing_draft_deletion') THEN
    RAISE EXCEPTION 'Unexpected target or missing native 047 history; stop';
  END IF;
  SELECT regexp_replace(prosrc, '[[:space:]]', '', 'g') INTO actual
    FROM pg_proc WHERE oid='registration_private.draft_delete_complete(uuid,uuid)'::regprocedure;
  IF actual IS NULL OR actual NOT IN ('DECLAREidentity_hashtext;BEGINPERFORM1FROMpublic.applicant_sessionsWHEREapplication_id=appFORUPDATE;SELECTnational_id_hashINTOidentity_hashFROMpublic.trainee_applicationsWHEREid=appANDdeletion_requested_atISNOTNULLFORUPDATE;IFNOTFOUNDTHENRAISEEXCEPTION''Draftisnotfrozenfordeletion''USINGERRCODE=''23514'';ENDIF;PERFORM1FROMpublic.registration_draft_deletionsWHEREapplication_id=appANDstatus=''PROCESSING''ANDclaim_id=claimANDlease_until>now()FORUPDATE;IFNOTFOUNDTHENRAISEEXCEPTION''Deletionleaseexpired''USINGERRCODE=''23514'';ENDIF;PERFORMregistration_private.assert_unsubmitted_draft(app);PERFORMpg_advisory_xact_lock(hashtextextended(''application-identity:''||identity_hash,0));IFEXISTS(SELECT1FROMstorage.objectsWHEREbucket_id=''trainee-documents''ANDnameLIKE''registration/application/''||app::text||''/%'')THENRAISEEXCEPTION''Storagecleanupisincomplete''USINGERRCODE=''23514'';ENDIF;UPDATEpublic.registration_draft_deletionsSETpurge_xid=txid_current()WHEREapplication_id=app;DELETEFROMpublic.applicant_sessionsWHEREapplication_id=app;DELETEFROMpublic.trainee_application_evidenceWHEREapplication_id=app;DELETEFROMpublic.trainee_application_eventsWHEREapplication_id=app;--Deleteonlyapplicant-owneddependencies,leavinguserrecoveryand--approvedorhistoricalregistrationrecordsundertheirexistingprotections.DELETEFROMpublic.password_reset_challengesWHEREapplication_id=appANDuser_idISNULL;DELETEFROMpublic.password_recovery_bindingsWHEREapplication_id=appANDuser_idISNULL;DELETEFROMpublic.application_credentialsWHEREapplication_id=app;DELETEFROMpublic.trainee_applicationsWHEREid=app;UPDATEpublic.registration_draft_deletionsSETstatus=''COMPLETE'',completed_at=now(),claim_id=NULL,lease_until=NULL,purge_xid=NULLWHEREapplication_id=app;END', 'DECLAREidentity_hashtext;BEGINPERFORM1FROMpublic.applicant_sessionsWHEREapplication_id=appFORUPDATE;SELECTnational_id_hashINTOidentity_hashFROMpublic.trainee_applicationsWHEREid=appFORUPDATE;PERFORM1FROMpublic.registration_draft_deletionsWHEREapplication_id=appANDstatus=''PROCESSING''ANDclaim_id=claimANDlease_until>now()FORUPDATE;IFNOTFOUNDTHENRAISEEXCEPTION''Deletionleaseexpired''USINGERRCODE=''23514'';ENDIF;PERFORMregistration_private.assert_unsubmitted_draft(app);PERFORMpg_advisory_xact_lock(hashtextextended(''application-identity:''||identity_hash,0));IFEXISTS(SELECT1FROMstorage.objectsWHEREbucket_id=''trainee-documents''ANDnameLIKE''registration/application/''||app::text||''/%'')THENRAISEEXCEPTION''Storagecleanupisincomplete''USINGERRCODE=''23514'';ENDIF;UPDATEpublic.registration_draft_deletionsSETpurge_xid=txid_current()WHEREapplication_id=app;DELETEFROMpublic.applicant_sessionsWHEREapplication_id=app;DELETEFROMpublic.trainee_application_evidenceWHEREapplication_id=app;DELETEFROMpublic.trainee_application_eventsWHEREapplication_id=app;--Deleteonlyapplicant-owneddependencies,leavinguserrecoveryand--approvedorhistoricalregistrationrecordsundertheirexistingprotections.DELETEFROMpublic.password_reset_challengesWHEREapplication_id=appANDuser_idISNULL;DELETEFROMpublic.password_recovery_bindingsWHEREapplication_id=appANDuser_idISNULL;DELETEFROMpublic.application_credentialsWHEREapplication_id=app;DELETEFROMpublic.trainee_applicationsWHEREid=app;UPDATEpublic.registration_draft_deletionsSETstatus=''COMPLETE'',completed_at=now(),claim_id=NULL,lease_until=NULL,purge_xid=NULLWHEREapplication_id=app;END') THEN
    RAISE EXCEPTION 'Unrecognized deletion function; do not reconcile or replace';
  END IF;
END $preflight$;
-- Preserve the existing worker-only lease and never-submitted draft checks.
CREATE OR REPLACE FUNCTION registration_private.draft_delete_complete(app uuid, claim uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE identity_hash text;
BEGIN
  PERFORM 1 FROM public.applicant_sessions WHERE application_id=app FOR UPDATE;
  SELECT national_id_hash INTO identity_hash
    FROM public.trainee_applications WHERE id=app AND deletion_requested_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft is not frozen for deletion' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.registration_draft_deletions WHERE application_id=app AND status='PROCESSING' AND claim_id=claim AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deletion lease expired' USING ERRCODE='23514'; END IF;
  PERFORM registration_private.assert_unsubmitted_draft(app);
  PERFORM pg_advisory_xact_lock(hashtextextended('application-identity:'||identity_hash,0));
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='trainee-documents' AND name LIKE 'registration/application/'||app::text||'/%') THEN
    RAISE EXCEPTION 'Storage cleanup is incomplete' USING ERRCODE='23514';
  END IF;
  UPDATE public.registration_draft_deletions SET purge_xid=txid_current() WHERE application_id=app;
  DELETE FROM public.applicant_sessions WHERE application_id=app;
  DELETE FROM public.trainee_application_evidence WHERE application_id=app;
  DELETE FROM public.trainee_application_events WHERE application_id=app;
  -- Delete only applicant-owned dependencies, leaving user recovery and
  -- approved or historical registration records under their existing protections.
  DELETE FROM public.password_reset_challenges WHERE application_id=app AND user_id IS NULL;
  DELETE FROM public.password_recovery_bindings WHERE application_id=app AND user_id IS NULL;
  DELETE FROM public.application_credentials WHERE application_id=app;
  DELETE FROM public.trainee_applications WHERE id=app;
  UPDATE public.registration_draft_deletions SET status='COMPLETE',completed_at=now(),claim_id=NULL,lease_until=NULL,purge_xid=NULL WHERE application_id=app;
END $$;


-- 047's verified completion routine supersedes 042. Do not replay the older function.
INSERT INTO public.schema_migrations(filename) VALUES
 ('042_draft_deletion_password_dependencies.sql'),
 ('047_credential_bearing_draft_deletion.sql') ON CONFLICT (filename) DO NOTHING;
