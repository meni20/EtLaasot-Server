ALTER TABLE public.volunteer_activity ADD COLUMN client_request_id uuid;
CREATE UNIQUE INDEX volunteer_activity_request_unique ON public.volunteer_activity(volunteer_id,client_request_id) WHERE client_request_id IS NOT NULL;
ALTER TABLE public.attendee ADD COLUMN attendance_manual boolean NOT NULL DEFAULT false;
UPDATE public.attendee SET attendance_manual=true
WHERE checked_in_by IS NOT NULL AND "eventId" IN (SELECT event_id FROM public.recurring_sessions);
