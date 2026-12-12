import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  RecurringSessionService,
  sessionDate,
} from './recurring-session.service';
import Event from '../event/entities/event.entity';
import Attendee from '../attendee/entities/attendee.entity';
import EventPairing from '../attendee/entities/event-pairing.entity';
import User from '../user/entities/user.entity';
import VolunteerActivity from '../activity/entities/activity.entity';

describe('recurring permanent assignments and immutable session snapshots', () => {
  afterEach(() => jest.restoreAllMocks());
  const activity = {
    id: 'activity',
    branch_id: 'branch',
    activity_year: Number(sessionDate().slice(0, 4)),
    name: 'משחקייה',
    kind: 'playroom',
    weekday: 1,
    archived: false,
    event_id: 'container',
  };
  const actor = {
    userId: 'mentor',
    roles: [{ roleId: 1, branchId: 'branch' }],
  };
  const tx = { LOCK: { NO_KEY_UPDATE: 'NO KEY UPDATE' } };
  function setup({
    existing = false,
    permanent = true,
    snapshot = true,
    denied = false,
  } = {}) {
    const query = jest.fn(async (sql: string) => {
      if (sql.startsWith('SELECT * FROM recurring_activities'))
        return [activity];
      if (sql.includes('SELECT event_id FROM recurring_sessions'))
        return existing ? [{ event_id: 'session' }] : [];
      if (sql.includes('FROM recurring_activities a'))
        return permanent ? [{ mentorId: 'mentor', traineeId: 'trainee' }] : [];
      return [];
    });
    const db = { query, transaction: jest.fn(async (work) => work(tx)) };
    const auth = {
      assertBranchAccess: jest.fn(() => {
        if (denied) throw new ForbiddenException();
      }),
      assertUserBelongsToBranch: jest.fn(),
      assertUserHasRole: jest.fn(),
    };
    jest.spyOn(User, 'findByPk').mockResolvedValue({ isActive: true } as never);
    jest.spyOn(VolunteerActivity, 'findOne').mockResolvedValue(null);
    jest.spyOn(Event, 'create').mockResolvedValue({ id: 'session' } as never);
    jest
      .spyOn(EventPairing, 'findOne')
      .mockResolvedValue(snapshot ? ({ id: 'snapshot' } as never) : null);
    const createPair = jest
      .spyOn(EventPairing, 'create')
      .mockResolvedValue({} as never);
    const members = ['mentor', 'trainee'].map((userId) => ({
      userId,
      checkedIn: false,
      attendanceManual: userId === 'mentor',
      update: jest.fn(),
    }));
    jest.spyOn(Attendee, 'findAll').mockResolvedValue(members as never);
    jest.spyOn(Attendee, 'create').mockResolvedValue({} as never);
    const report = { id: 'report' };
    const createReport = jest.fn().mockResolvedValue(report);
    return {
      service: new RecurringSessionService(db as never, auth as never),
      db,
      createPair,
      members,
      createReport,
      report,
    };
  }
  it('creates snapshots from permanent pairs without reading container event pairings', async () => {
    const s = setup();
    expect(
      await s.service.resolve(activity, sessionDate(), tx as never, true),
    ).toBe('session');
    expect(s.createPair).toHaveBeenCalledWith(
      {
        eventId: 'session',
        mentorId: 'mentor',
        traineeId: 'trainee',
        branchId: 'branch',
      },
      { transaction: tx },
    );
    expect(EventPairing.findOne).not.toHaveBeenCalled();
    expect(
      s.db.query.mock.calls.some(([sql]) => sql.includes('mentor_assignment')),
    ).toBe(true);
  });
  it('does not rewrite existing session pairings or rosters', async () => {
    const s = setup({ existing: true });
    expect(
      await s.service.resolve(activity, sessionDate(), tx as never, true),
    ).toBe('session');
    expect(s.createPair).not.toHaveBeenCalled();
    expect(Attendee.create).not.toHaveBeenCalled();
    expect(Event.create).not.toHaveBeenCalled();
  });
  it('starts from a permanent pair, retains manual corrections, and requires trainee confirmation', async () => {
    const s = setup({ existing: true });
    expect(
      await s.service.start(
        actor,
        activity.id,
        'trainee',
        'request',
        false,
        s.createReport,
      ),
    ).toBe(s.report);
    expect(s.createReport).toHaveBeenCalledWith('session', 'branch', tx);
    expect(s.members[0].update).not.toHaveBeenCalled();
    expect(s.members[1].update).not.toHaveBeenCalled();
    await s.service.start(
      actor,
      activity.id,
      'trainee',
      'another',
      true,
      s.createReport,
    );
    expect(s.members[1].update).toHaveBeenCalledTimes(1);
    expect(s.members[0].update).not.toHaveBeenCalled();
  });
  it('rejects inactive or absent permanent pairs even when a temporary snapshot exists', async () => {
    const s = setup({ permanent: false });
    await expect(
      s.service.start(
        actor,
        activity.id,
        'trainee',
        'request',
        false,
        s.createReport,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(s.createReport).not.toHaveBeenCalled();
    expect(Event.create).not.toHaveBeenCalled();
  });
  it('does not overwrite an old session when the permanent assignment changes', async () => {
    const s = setup({ existing: true, snapshot: false });
    await expect(
      s.service.start(
        actor,
        activity.id,
        'trainee',
        'request',
        false,
        s.createReport,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.createPair).not.toHaveBeenCalled();
    expect(s.createReport).not.toHaveBeenCalled();
  });
  it('checks branch authorization before creating a report or session', async () => {
    const s = setup({ denied: true });
    await expect(
      s.service.start(
        actor,
        activity.id,
        'trainee',
        'request',
        false,
        s.createReport,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(s.createReport).not.toHaveBeenCalled();
    expect(Event.create).not.toHaveBeenCalled();
  });
});
