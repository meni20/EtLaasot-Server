ALTER TABLE public.event ADD COLUMN recurring_container boolean NOT NULL DEFAULT false;
CREATE TABLE public.recurring_activities (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 branch_id varchar(50) NOT NULL REFERENCES public.branch(id),
 activity_year integer NOT NULL CHECK(activity_year BETWEEN 2000 AND 2200),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
 weekday integer NOT NULL CHECK(weekday BETWEEN 0 AND 6),
 kind text NOT NULL CHECK(kind IN ('playroom','home-mentoring')),
 archived boolean NOT NULL DEFAULT false,
 event_id uuid NOT NULL UNIQUE REFERENCES public.event(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recurring_activities_branch_year ON public.recurring_activities(branch_id,activity_year);
CREATE TABLE public.recurring_sessions (
 activity_id uuid NOT NULL REFERENCES public.recurring_activities(id),
 session_date date NOT NULL,
 event_id uuid NOT NULL UNIQUE REFERENCES public.event(id),
 PRIMARY KEY(activity_id,session_date)
);
DO $acl$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['recurring_activities','recurring_sessions'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO etlaasot_app',t);
 EXECUTE format('CREATE POLICY recurring_server_only ON public.%I FOR ALL TO etlaasot_app USING(true) WITH CHECK(true)',t);
 END LOOP;
END $acl$;
