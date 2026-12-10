import { VolunteerActivityStatus } from '../activity.constants';

export interface IVolunteerActivity {
  clientRequestId?: string;
  id?: string;
  volunteerId: string;
  traineeId: string;
  eventId: string;
  branchId?: string | null;
  startTime: Date;
  endTime?: Date | null;
  status: VolunteerActivityStatus;
  notes?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}
