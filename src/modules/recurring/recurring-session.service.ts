import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { QueryTypes, Transaction } from 'sequelize';
import Event from '../event/entities/event.entity';
import Attendee from '../attendee/entities/attendee.entity';
import EventPairing from '../attendee/entities/event-pairing.entity';
import User from '../user/entities/user.entity';
import VolunteerActivity from '../activity/entities/activity.entity';
import { AuthorizationService, AuthUser } from '../auth/authorization.service';
import {
  getZonedDateParts,
  calculateDurationMinutes,
} from '../activity/activity.utils';

export type RecurringActivityRow = {
  id: string;
  branch_id: string;
  activity_year: number;
  name: string;
  kind: string;
  archived: boolean;
  event_id: string;
};
export function sessionDate(now = new Date()) {
  const { year, month, day } = getZonedDateParts(now);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
// Permanent assignments supply current pairs; event_pairing is only a session snapshot.
const PERMANENT_PAIR_JOINS = `
 JOIN mentor_assignment p ON p."branchId"=a.branch_id AND p."isActive"=true AND p."deletedAt" IS NULL
 JOIN attendee m ON m."eventId"=a.event_id AND m."userId"=p."mentorId" AND m."deletedAt" IS NULL
 JOIN attendee t ON t."eventId"=a.event_id AND t."userId"=p."traineeId" AND t."deletedAt" IS NULL
 JOIN public."user" v ON v.id=p."mentorId" AND v.is_active=true AND v."deletedAt" IS NULL
 JOIN public."user" u ON u.id=p."traineeId" AND u.is_active=true AND u."deletedAt" IS NULL
 AND EXISTS (SELECT 1 FROM user_roles r WHERE r."userId"=v.id AND r."roleId"=1 AND r."deletedAt" IS NULL)
 AND EXISTS (SELECT 1 FROM user_roles r WHERE r."userId"=u.id AND r."roleId"=2 AND r."deletedAt" IS NULL)
 AND (v."branchId"=a.branch_id OR EXISTS (SELECT 1 FROM user_roles r WHERE r."userId"=v.id AND r."resourceId"=a.branch_id AND r."deletedAt" IS NULL))
 AND (u."branchId"=a.branch_id OR EXISTS (SELECT 1 FROM user_roles r WHERE r."userId"=u.id AND r."resourceId"=a.branch_id AND r."deletedAt" IS NULL))`;
@Injectable()
export class RecurringSessionService {
  constructor(
    @InjectConnection() private db: Sequelize,
    private auth: AuthorizationService,
  ) {}
  private permanentPairs(activityId: string, transaction: Transaction) {
    return this.db.query<{ mentorId: string; traineeId: string }>(
      `SELECT p."mentorId",p."traineeId" FROM recurring_activities a
       ${PERMANENT_PAIR_JOINS} WHERE a.id=:activityId FOR SHARE OF p`,
      { replacements: { activityId }, type: QueryTypes.SELECT, transaction },
    );
  }
  async resolve(
    activity: RecurringActivityRow,
    date: string,
    transaction: Transaction,
    create: boolean,
  ) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number(date.slice(0, 4)) !== activity.activity_year ||
      !Number.isFinite(new Date(`${date}T12:00:00Z`).getTime()) ||
      new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date
    )
      throw new BadRequestException('תאריך אינו בשנת הפעילות');
    const [existing] = await this.db.query<{ event_id: string }>(
      'SELECT event_id FROM recurring_sessions WHERE activity_id=:id AND session_date=:date',
      {
        replacements: { id: activity.id, date },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    if (existing) return existing.event_id;
    if (!create || activity.archived)
      throw new NotFoundException('מפגש אינו זמין');
    // Callers hold the activity row lock, serializing both admin and mobile creation.
    const event = await Event.create(
      {
        name: activity.name,
        branchId: activity.branch_id,
        startDate: new Date(`${date}T12:00:00Z`),
        endDate: new Date(`${date}T14:00:00Z`),
        eventType: activity.kind === 'playroom' ? 'playroom' : 'meeting',
        audience: 'ALL',
        description: 'מפגש פעילות קבועה',
        recurringContainer: true,
        address: '',
      },
      { transaction },
    );
    await this.db.query(
      'INSERT INTO recurring_sessions(activity_id,session_date,event_id) VALUES(:id,:date,:eventId)',
      {
        replacements: { id: activity.id, date, eventId: event.id },
        transaction,
      },
    );
    const roster = await Attendee.findAll({
      where: { eventId: activity.event_id },
      transaction,
    });
    for (const member of roster)
      await Attendee.create(
        { eventId: event.id, userId: member.userId } as never,
        { transaction },
      );
    const pairs = await this.permanentPairs(activity.id, transaction);
    for (const pair of pairs)
      await EventPairing.create(
        {
          eventId: event.id,
          mentorId: pair.mentorId,
          traineeId: pair.traineeId,
          branchId: activity.branch_id,
        },
        { transaction },
      );
    return event.id;
  }
  async eligible(actor: AuthUser) {
    if (!actor.roles?.some((role) => role.roleId === 1))
      throw new ForbiddenException();
    const date = sessionDate();
    // Return only this volunteer's active memberships and authorized scoped pairs.
    const rows = await this.db.query<
      RecurringActivityRow & { traineeId: string; traineeName: string }
    >(
      `SELECT a.*,p."traineeId",u.name AS "traineeName"
       FROM recurring_activities a
       ${PERMANENT_PAIR_JOINS}
       LEFT JOIN recurring_sessions s ON s.activity_id=a.id AND s.session_date=:date
       WHERE p."mentorId"=:userId AND a.archived=false AND a.activity_year=:year
       AND (s.event_id IS NULL OR EXISTS (
         SELECT 1 FROM event_pairing sp
         JOIN attendee sm ON sm."eventId"=sp."eventId" AND sm."userId"=sp."mentorId" AND sm."deletedAt" IS NULL
         JOIN attendee st ON st."eventId"=sp."eventId" AND st."userId"=sp."traineeId" AND st."deletedAt" IS NULL
         WHERE sp."eventId"=s.event_id AND sp."mentorId"=:userId AND sp."traineeId"=p."traineeId" AND sp."deletedAt" IS NULL
       )) ORDER BY a.name`,
      {
        replacements: {
          userId: actor.userId ?? actor.sub,
          year: Number(date.slice(0, 4)),
          date,
        },
        type: QueryTypes.SELECT,
      },
    );
    const authorized = await Promise.all(
      rows.map(async (row) => {
        try {
          this.auth.assertBranchAccess(actor, row.branch_id);
          await Promise.all([
            this.auth.assertUserBelongsToBranch(
              actor.userId ?? actor.sub!,
              row.branch_id,
            ),
            this.auth.assertUserBelongsToBranch(row.traineeId, row.branch_id),
            this.auth.assertUserHasRole(row.traineeId, 2),
          ]);
          return row;
        } catch {
          return null;
        }
      }),
    );
    return authorized
      .filter((row) => row !== null)
      .map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        branchId: row.branch_id,
        year: row.activity_year,
        traineeId: row.traineeId,
        traineeName: row.traineeName,
        date,
      }));
  }
  async start(
    actor: AuthUser,
    id: string,
    traineeId: string,
    requestId: string,
    confirmTrainee: boolean,
    createReport: (
      eventId: string,
      branchId: string,
      transaction: Transaction,
    ) => Promise<VolunteerActivity>,
  ) {
    const userId = actor.userId ?? actor.sub;
    if (!userId || !actor.roles?.some((role) => role.roleId === 1))
      throw new ForbiddenException();
    return this.db.transaction(async (transaction) => {
      const volunteer = await User.findByPk(userId, {
        transaction,
        // Serialize this volunteer's starts while allowing session roster FK checks.
        lock: transaction.LOCK.NO_KEY_UPDATE,
      });
      if (!volunteer?.isActive) throw new ForbiddenException();
      const previous = await VolunteerActivity.findOne({
        where: { volunteerId: userId, clientRequestId: requestId },
        transaction,
      });
      if (previous) {
        const [scope] = await this.db.query<{ activity_id: string }>(
          'SELECT activity_id FROM recurring_sessions WHERE event_id=:eventId',
          {
            replacements: { eventId: previous.eventId },
            type: QueryTypes.SELECT,
            transaction,
          },
        );
        if (scope?.activity_id !== id || previous.traineeId !== traineeId)
          throw new ConflictException('בקשה זו כבר שימשה לפעילות אחרת');
        return previous;
      }
      const [activity] = await this.db.query<RecurringActivityRow>(
        'SELECT * FROM recurring_activities WHERE id=:id FOR UPDATE',
        { replacements: { id }, type: QueryTypes.SELECT, transaction },
      );
      if (!activity || activity.archived) throw new NotFoundException();
      this.auth.assertBranchAccess(actor, activity.branch_id);
      await this.auth.assertUserBelongsToBranch(userId, activity.branch_id);
      await this.auth.assertUserBelongsToBranch(traineeId, activity.branch_id);
      await this.auth.assertUserHasRole(traineeId, 2);
      if (
        await VolunteerActivity.findOne({
          where: { volunteerId: userId, status: 'ACTIVE' },
          transaction,
          paranoid: false,
        })
      )
        throw new ConflictException('קיימת פעילות פעילה');
      const currentPairs = await this.permanentPairs(activity.id, transaction);
      if (
        !currentPairs.some(
          (pair) => pair.mentorId === userId && pair.traineeId === traineeId,
        )
      )
        throw new ForbiddenException('נדרש רישום ושיבוץ בפעילות');
      const eventId = await this.resolve(
        activity,
        sessionDate(),
        transaction,
        true,
      );
      // An existing session is historical: do not silently change its roster/pairing.
      if (
        !(await EventPairing.findOne({
          where: { eventId, mentorId: userId, traineeId },
          transaction,
        }))
      )
        throw new ConflictException(
          'השיבוץ השתנה מאז יצירת המפגש; נדרש טיפול מנהל',
        );
      const sessionMembers = await Attendee.findAll({
        where: { eventId, userId: [userId, traineeId] },
        transaction,
      });
      if (sessionMembers.length !== 2)
        throw new ConflictException('הרישום למפגש אינו תואם');
      const report = await createReport(
        eventId,
        activity.branch_id,
        transaction,
      );
      for (const member of sessionMembers) {
        if (member.userId !== userId && !confirmTrainee) continue;
        // Manual corrections and first check-in attribution always take precedence.
        if (!member.attendanceManual && !member.checkedIn)
          await member.update(
            { checkedIn: true, checkedInAt: new Date(), checkedInBy: userId },
            { transaction },
          );
      }
      return report;
    });
  }
  async attendance(eventId: string, transaction?: Transaction) {
    const members = await Attendee.findAll({
      where: { eventId },
      include: [{ association: 'user', attributes: ['id', 'name'] }],
      transaction,
    });
    const reports = await VolunteerActivity.findAll({
      where: { eventId },
      include: [{ association: 'trainee', attributes: ['id', 'name'] }],
      transaction,
      order: [['startTime', 'ASC']],
    });
    const pairs = await EventPairing.findAll({
      where: { eventId },
      include: [{ association: 'trainee', attributes: ['id', 'name'] }],
      transaction,
    });
    return members.map((member) => ({
      ...member.toJSON(),
      pairedTrainee:
        pairs.find((pair) => pair.mentorId === member.userId)?.trainee ?? null,
      reports: reports
        .filter((report) => report.volunteerId === member.userId)
        .map((report) => ({
          ...report.toJSON(),
          durationMinutes: calculateDurationMinutes(
            report.startTime,
            report.endTime,
          ),
        })),
    }));
  }
}
