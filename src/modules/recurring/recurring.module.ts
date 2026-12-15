import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  ConflictException,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  IsArray,
  ArrayMaxSize,
  ArrayUnique,
} from 'class-validator';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { QueryTypes, Transaction } from 'sequelize';
import Event from '../event/entities/event.entity';
import Attendee from '../attendee/entities/attendee.entity';
import AttendeeService from '../attendee/attendee.service';
import { AttendeeModule } from '../attendee/attendee.module';
import { AuthorizationService, AuthUser } from '../auth/authorization.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RecurringSessionService } from './recurring-session.service';

export class ActivityDto {
  @IsString() @MinLength(1) @MaxLength(50) branchId: string;
  @IsInt() @Min(2000) @Max(2200) year: number;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsInt() @Min(0) @Max(6) weekday: number;
  @IsIn(['playroom', 'home-mentoring']) kind: string;
  @IsBoolean() archived: boolean;
}
class ActionDto {
  @IsIn([
    'register',
    'unregister',
    'pair',
    'unpair',
    'session',
    'session-read',
    'attendance',
  ])
  action: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @IsUUID() mentorId?: string;
  @IsOptional() @IsUUID() traineeId?: string;
  @IsOptional() @IsUUID() pairingId?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
  @IsOptional() @IsBoolean() present?: boolean;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}
class MembershipsDto {
  @IsString() @MinLength(1) @MaxLength(50) branchId: string;
  @IsInt() @Min(2000) @Max(2200) year: number;
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  activityIds: string[];
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  expectedActivityIds: string[];
}
type Activity = {
  id: string;
  branch_id: string;
  activity_year: number;
  name: string;
  weekday: number;
  kind: string;
  archived: boolean;
  event_id: string;
};
@Injectable()
export class RecurringService {
  constructor(
    @InjectConnection() private db: Sequelize,
    private attendees: AttendeeService,
    private auth: AuthorizationService,
    private sessions?: RecurringSessionService,
  ) {}
  async list(actor: AuthUser, branchId: string) {
    this.auth.assertAdminForBranch(actor, branchId);
    return this.db.query<Activity>(
      'SELECT * FROM public.recurring_activities WHERE branch_id=:branchId ORDER BY activity_year DESC,name',
      { replacements: { branchId }, type: QueryTypes.SELECT },
    );
  }
  private async membershipTarget(
    actor: AuthUser,
    userId: string,
    branchId: string,
  ) {
    this.auth.assertAdminForBranch(actor, branchId);
    await this.auth.assertAdminForUserUuid(actor, userId);
    await this.auth.assertUserBelongsToBranch(userId, branchId);
    const roles = await this.db.query(
      'SELECT 1 FROM user_roles WHERE "userId"=:userId AND "roleId" IN (1,2) AND "deletedAt" IS NULL',
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    if (!roles.length) throw new BadRequestException('נדרש חניך או מתנדב קיים');
  }
  async memberships(
    actor: AuthUser,
    userId: string,
    branchId: string,
    year: number,
  ) {
    if (!Number.isInteger(year) || year < 2000 || year > 2200)
      throw new BadRequestException('שנת פעילות אינה תקינה');
    await this.membershipTarget(actor, userId, branchId);
    return this.db.query<Activity & { registered: boolean }>(
      `SELECT a.*,EXISTS(SELECT 1 FROM attendee m WHERE m."eventId"=a.event_id AND m."userId"=:userId AND m."deletedAt" IS NULL) AS registered FROM recurring_activities a WHERE a.branch_id=:branchId AND a.activity_year=:year AND a.archived=false ORDER BY a.kind,a.name,a.id`,
      { replacements: { userId, branchId, year }, type: QueryTypes.SELECT },
    );
  }
  async updateMemberships(
    actor: AuthUser,
    userId: string,
    dto: MembershipsDto,
  ) {
    await this.membershipTarget(actor, userId, dto.branchId);
    return this.db.transaction(async (transaction) => {
      // The same activity locks are used by registration and mobile session creation.
      const activities = await this.db.query<Activity>(
        'SELECT * FROM recurring_activities WHERE branch_id=:branchId AND activity_year=:year AND archived=false ORDER BY id FOR UPDATE',
        {
          replacements: { branchId: dto.branchId, year: dto.year },
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      const validIds = new Set(activities.map((activity) => activity.id));
      if (
        [...dto.activityIds, ...dto.expectedActivityIds].some(
          (id) => !validIds.has(id),
        )
      )
        throw new BadRequestException('הפעילות אינה שייכת לסניף ולשנה שנבחרו');
      const members = activities.length
        ? await Attendee.findAll({
            where: {
              userId,
              eventId: activities.map((activity) => activity.event_id),
            },
            transaction,
          })
        : [];
      const currentIds = activities
        .filter((activity) =>
          members.some((member) => member.eventId === activity.event_id),
        )
        .map((activity) => activity.id)
        .sort();
      if (
        JSON.stringify(currentIds) !==
        JSON.stringify([...dto.expectedActivityIds].sort())
      )
        throw new ConflictException('הרישום השתנה. יש לרענן לפני שמירה');
      const selected = new Set(dto.activityIds);
      for (const activity of activities) {
        if (selected.has(activity.id) !== currentIds.includes(activity.id))
          await this.attendees.setRecurringMembership(
            userId,
            activity.event_id,
            selected.has(activity.id),
            transaction,
          );
      }
      return { ok: true };
    });
  }
  async activity(actor: AuthUser, id: string, transaction?: Transaction) {
    const [row] = await this.db.query<Activity>(
      `SELECT * FROM public.recurring_activities WHERE id=:id ${transaction ? 'FOR UPDATE' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!row) throw new NotFoundException();
    this.auth.assertAdminForBranch(actor, row.branch_id);
    return row;
  }
  async save(actor: AuthUser, dto: ActivityDto, id?: string) {
    this.auth.assertAdminForBranch(actor, dto.branchId);
    if (!dto.name.trim()) throw new BadRequestException('יש להזין שם פעילות');
    return this.db.transaction(async (transaction) => {
      if (id) {
        const old = await this.activity(actor, id, transaction);
        if (old.branch_id !== dto.branchId || old.activity_year !== dto.year)
          throw new BadRequestException(
            'יש ליצור פעילות חדשה לסניף או לשנה אחרת',
          );
        await this.db.query(
          'UPDATE public.recurring_activities SET name=:name,weekday=:weekday,kind=:kind,archived=:archived WHERE id=:id',
          { replacements: { ...dto, name: dto.name.trim(), id }, transaction },
        );
        await Event.update(
          { name: dto.name.trim() },
          { where: { id: old.event_id }, transaction },
        );
        return { id };
      }
      const event = await Event.create(
        {
          name: dto.name.trim(),
          branchId: dto.branchId,
          startDate: new Date(`${dto.year}-01-01T12:00:00Z`),
          endDate: new Date(`${dto.year}-12-31T12:00:00Z`),
          eventType: 'playroom',
          audience: 'ALL',
          description: 'פעילות קבועה',
          recurringContainer: true,
          address: '',
        } as never,
        { transaction },
      );
      const [row] = await this.db.query<{ id: string }>(
        'INSERT INTO public.recurring_activities(branch_id,activity_year,name,weekday,kind,archived,event_id) VALUES(:branchId,:year,:name,:weekday,:kind,:archived,:eventId) RETURNING id',
        {
          replacements: { ...dto, name: dto.name.trim(), eventId: event.id },
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      return row;
    });
  }
  async detail(actor: AuthUser, id: string) {
    const activity = await this.activity(actor, id);
    const roster = await this.attendees.getAllAttendeesByEvent(
      activity.event_id,
    );
    const participants = await this.attendees.getParticipantsByEvent(
      activity.event_id,
      actor,
    );
    const candidates = await this.db.query(
      'SELECT DISTINCT u.id,u.name,r."roleId" FROM public."user" u JOIN public.user_roles r ON r."userId"=u.id WHERE u."deletedAt" IS NULL AND u.is_active=true AND r."deletedAt" IS NULL AND r."roleId" IN (1,2) AND (u."branchId"=:branchId OR r."resourceId"=:branchId)',
      {
        replacements: { branchId: activity.branch_id },
        type: QueryTypes.SELECT,
      },
    );
    const sessions = await this.db.query(
      'SELECT s.session_date AS date,s.event_id AS "eventId",CASE WHEN e.name <> a.name THEN e.name ELSE NULL END AS topic FROM public.recurring_sessions s JOIN public.event e ON e.id=s.event_id JOIN public.recurring_activities a ON a.id=s.activity_id WHERE s.activity_id=:id ORDER BY s.session_date DESC',
      { replacements: { id }, type: QueryTypes.SELECT },
    );
    return { activity, roster, participants, candidates, sessions };
  }
  async action(actor: AuthUser, id: string, dto: ActionDto) {
    return this.db.transaction(async (transaction) => {
      const activity = await this.activity(actor, id, transaction);
      if (
        activity.archived &&
        !['session', 'session-read'].includes(dto.action)
      )
        throw new BadRequestException('הפעילות בארכיון');
      const eventId = activity.event_id;
      if (dto.action === 'register') {
        if (!dto.userId) throw new BadRequestException();
        await this.membershipTarget(actor, dto.userId, activity.branch_id);
        return this.attendees.setRecurringMembership(
          dto.userId,
          eventId,
          true,
          transaction,
        );
      }
      if (dto.action === 'unregister') {
        const attendee = await Attendee.findOne({
          where: { eventId, userId: dto.userId ?? null },
        });
        if (!attendee) throw new NotFoundException();
        return this.attendees.setRecurringMembership(
          attendee.userId,
          eventId,
          false,
          transaction,
        );
      }
      if (dto.action === 'pair') {
        if (!dto.mentorId || !dto.traineeId) throw new BadRequestException();
        return this.attendees.createManualPairing(
          eventId,
          dto.mentorId,
          dto.traineeId,
          actor,
        );
      }
      if (dto.action === 'unpair') {
        if (!dto.pairingId) throw new BadRequestException();
        return this.attendees.deletePairingWithAttendees(
          eventId,
          dto.pairingId,
          actor,
        );
      }
      if (!dto.date) throw new BadRequestException('יש לבחור תאריך');
      const sessionEventId = await this.sessions!.resolve(
        activity,
        dto.date,
        transaction,
        dto.action === 'session',
      );
      if (dto.action === 'attendance') {
        if (!dto.userId || typeof dto.present !== 'boolean')
          throw new BadRequestException();
        const attendee = await Attendee.findOne({
          where: { eventId: sessionEventId, userId: dto.userId },
          transaction,
        });
        if (!attendee) throw new NotFoundException();
        await attendee.update(
          {
            checkedIn: dto.present,
            checkedInAt: dto.present ? new Date() : null,
            checkedInBy: actor.userId ?? actor.sub,
            attendanceManual: true,
            ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
          },
          { transaction },
        );
      }
      return this.sessions!.attendance(sessionEventId, transaction);
    });
  }
}
@Controller('recurring-activities')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(10000, 10001)
export class RecurringController {
  constructor(private service: RecurringService) {}
  @Get('members/:userId') memberships(
    @Req() req: { user: AuthUser },
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('branchId') branchId: string,
    @Query('year') year: string,
  ) {
    return this.service.memberships(req.user, userId, branchId, Number(year));
  }
  @Put('members/:userId') updateMemberships(
    @Req() req: { user: AuthUser },
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: MembershipsDto,
  ) {
    return this.service.updateMemberships(req.user, userId, dto);
  }
  @Get(':id/attendance') async attendance(
    @Req() req: { user: AuthUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query('date') date: string,
  ) {
    return this.service.action(req.user, id, { action: 'session-read', date });
  }
  @Get() list(
    @Req() req: { user: AuthUser },
    @Query('branchId') branchId: string,
  ) {
    return this.service.list(req.user, branchId);
  }
  @Get(':id') detail(
    @Req() req: { user: AuthUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.detail(req.user, id);
  }
  @Post() create(@Req() req: { user: AuthUser }, @Body() dto: ActivityDto) {
    return this.service.save(req.user, dto);
  }
  @Patch(':id') edit(
    @Req() req: { user: AuthUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivityDto,
  ) {
    return this.service.save(req.user, dto, id);
  }
  @Post(':id/actions') action(
    @Req() req: { user: AuthUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActionDto,
  ) {
    return this.service.action(req.user, id, dto);
  }
}
@Module({
  imports: [AttendeeModule],
  controllers: [RecurringController],
  providers: [RecurringService, RecurringSessionService],
  exports: [RecurringSessionService],
})
export class RecurringModule {}
