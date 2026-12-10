import { ConflictException, ForbiddenException } from '@nestjs/common';
import { RecurringService } from './recurring.module';
import Attendee from '../attendee/entities/attendee.entity';
import AttendeeService from '../attendee/attendee.service';
describe('personal recurring memberships', () => {
  const actor = {
    userId: 'admin',
    roles: [{ roleId: 10000, branchId: 'branch-a' }],
  };
  const rows = [
    {
      id: 'a',
      event_id: 'event-a',
      branch_id: 'branch-a',
      activity_year: 2026,
    },
    {
      id: 'b',
      event_id: 'event-b',
      branch_id: 'branch-a',
      activity_year: 2026,
    },
  ];
  afterEach(() => jest.restoreAllMocks());
  function setup() {
    const tx = {};
    const db = {
      query: jest.fn(async (sql: string) =>
        sql.startsWith('SELECT 1') ? [{}] : rows,
      ),
      transaction: jest.fn(async (work) => work(tx)),
    };
    const attendees = {
      setRecurringMembership: jest.fn(),
      deleteAttendee: jest.fn(),
    };
    const auth = {
      assertAdminForBranch: jest.fn(),
      assertAdminForUserUuid: jest.fn(),
      assertUserBelongsToBranch: jest.fn(),
    };
    const service = new RecurringService(
      db as never,
      attendees as never,
      auth as never,
    );
    jest
      .spyOn(Attendee, 'findAll')
      .mockResolvedValue([{ eventId: 'event-a' }] as never);
    return { db, tx, attendees, auth, service };
  }
  it('updates the existing roster with the same transaction and preserves pairings', async () => {
    const { service, attendees, tx } = setup();
    await service.updateMemberships(actor, 'user', {
      branchId: 'branch-a',
      year: 2026,
      activityIds: ['b'],
      expectedActivityIds: ['a'],
    });
    expect(attendees.setRecurringMembership.mock.calls).toEqual([
      ['user', 'event-a', false, tx],
      ['user', 'event-b', true, tx],
    ]);
    expect(attendees.deleteAttendee).not.toHaveBeenCalled();
  });
  it('rejects stale edits and foreign activity IDs before writing', async () => {
    const { service, attendees } = setup();
    await expect(
      service.updateMemberships(actor, 'user', {
        branchId: 'branch-a',
        year: 2026,
        activityIds: ['b'],
        expectedActivityIds: [],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.updateMemberships(actor, 'user', {
        branchId: 'branch-a',
        year: 2026,
        activityIds: ['foreign'],
        expectedActivityIds: ['a'],
      }),
    ).rejects.toThrow();
    expect(attendees.setRecurringMembership).not.toHaveBeenCalled();
  });
  it('checks branch permissions before user lookup or transactions', async () => {
    const { service, auth, db } = setup();
    auth.assertAdminForBranch.mockImplementation(() => {
      throw new ForbiddenException();
    });
    await expect(
      service.memberships(actor, 'user', 'branch-b', 2026),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateMemberships(actor, 'user', {
        branchId: 'branch-b',
        year: 2026,
        activityIds: [],
        expectedActivityIds: [],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(auth.assertAdminForUserUuid).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('uses repository membership operations without pairing or assignment operations', async () => {
    const repository = {
      createAttendee: jest.fn(),
      removeAttendee: jest.fn(),
      removePairingsForUsers: jest.fn(),
    };
    const service = new AttendeeService(
      repository as never,
      {} as never,
      {} as never,
    );
    await service.setRecurringMembership('user', 'event', true, {} as never);
    await service.setRecurringMembership('user', 'event', false, {} as never);
    expect(repository.createAttendee).toHaveBeenCalledWith('user', 'event', {});
    expect(repository.removeAttendee).toHaveBeenCalledWith('user', 'event', {});
    expect(repository.removePairingsForUsers).not.toHaveBeenCalled();
  });
});
