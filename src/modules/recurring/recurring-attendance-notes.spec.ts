import { RecurringService } from './recurring.module';
import { AuthorizationService } from '../auth/authorization.service';
import Attendee from '../attendee/entities/attendee.entity';

describe('recurring attendance correction notes', () => {
  afterEach(() => jest.restoreAllMocks());
  it('updates only the selected session participant and retains mobile correction precedence', async () => {
    const update = jest.fn();
    jest.spyOn(Attendee, 'findOne').mockResolvedValue({ update } as never);
    const tx = {};
    const db = { query: jest.fn().mockResolvedValue([{ branch_id: 'branch-a', event_id: 'roster' }]), transaction: jest.fn(work => work(tx)) };
    const sessions = { resolve: jest.fn().mockResolvedValue('session-event'), attendance: jest.fn().mockResolvedValue([]) };
    const service = new RecurringService(db as never, {} as never, new AuthorizationService(), sessions as never);
    await service.action({ userId: 'admin', roles: [{ roleId: 10000, branchId: 'branch-a' }] }, 'activity', { action: 'attendance', date: '2026-12-06', userId: 'trainee', present: false, notes: 'מחלה' });
    expect(Attendee.findOne).toHaveBeenCalledWith({ where: { eventId: 'session-event', userId: 'trainee' }, transaction: tx });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ checkedIn: false, attendanceManual: true, notes: 'מחלה' }), { transaction: tx });
    expect(sessions.resolve).toHaveBeenCalledWith(expect.anything(), '2026-12-06', tx, false);
  });
});
