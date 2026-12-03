-- DEV passkey support. Stores public-key credentials only; never biometric data.
CREATE TABLE public.webauthn_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public."user"(id) ON UPDATE CASCADE ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE CHECK (credential_id ~ '^[A-Za-z0-9_-]+$'),
  public_key bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 32 AND 4096),
  counter bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports text[] NOT NULL DEFAULT '{}'::text[],
  device_type text NOT NULL CHECK (device_type IN ('singleDevice', 'multiDevice')),
  backed_up boolean NOT NULL DEFAULT false,
  label text NOT NULL DEFAULT 'מפתח גישה' CHECK (length(btrim(label)) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  CONSTRAINT webauthn_credentials_updated_check CHECK (updated_at >= created_at),
  CONSTRAINT webauthn_credentials_used_check CHECK (last_used_at IS NULL OR last_used_at >= created_at)
);

CREATE INDEX webauthn_credentials_user_id_idx
  ON public.webauthn_credentials (user_id, created_at DESC);

CREATE TABLE public.webauthn_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public."user"(id) ON UPDATE CASCADE ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('REGISTRATION', 'AUTHENTICATION')),
  challenge_hash bytea NOT NULL CHECK (octet_length(challenge_hash) = 32),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webauthn_challenges_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes'),
  CONSTRAINT webauthn_challenges_consumed_check
    CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX webauthn_challenges_user_active_idx
  ON public.webauthn_challenges (user_id, purpose, expires_at)
  WHERE consumed_at IS NULL;
CREATE INDEX webauthn_challenges_expiry_idx
  ON public.webauthn_challenges (expires_at);

DO $acl$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['webauthn_credentials', 'webauthn_challenges'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role, etlaasot_app', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO etlaasot_app', tbl);
    EXECUTE format(
      'CREATE POLICY webauthn_server_only ON public.%I FOR ALL TO etlaasot_app USING (true) WITH CHECK (true)',
      tbl
    );
  END LOOP;
END $acl$;
