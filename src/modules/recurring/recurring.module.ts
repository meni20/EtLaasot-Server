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

export class ActivityDto {
  @IsString() @MinLength(1) @MaxLength(50) branchId: string;
  @IsInt() @Min(2000) @Max(2200) year: number;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsInt() @Min(0) @Max(6) weekday: number;
  @IsIn(['playroom', 'home-mentoring']) kind: string;
  @IsBoolean() archived: boolean;
}
class ActionDto {
  @IsIn(['register', 'unregister', 'pair', 'unpair', 'session', 'attendance'])
  action: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @IsUUID() mentorId?: string;
  @IsOptional() @IsUUID() traineeId?: string;
  @IsOptional() @IsUUID() pairingId?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
  @IsOptional() @IsBoolean() present?: boolean;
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
  ) {}
  async list(actor: AuthUser, branchId: string) {
    this.auth.assertAdminForBranch(actor, branchId);
    return this.db.query<Activity>(
      'SELECT * FROM public.recurring_activities WHERE branch_id=:branchId ORDER BY activity_year DESC,name',
      { replacements: { branchId }, type: QueryTypes.SELECT },
    );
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
      'SELECT session_date AS date,event_id AS "eventId" FROM public.recurring_sessions WHERE activity_id=:id ORDER BY session_date DESC',
      { replacements: { id }, type: QueryTypes.SELECT },
    );
    return { activity, roster, participants, candidates, sessions };
  }
  async action(actor: AuthUser, id: string, dto: ActionDto) {
    return this.db.transaction(async (transaction) => {
      const activity = await this.activity(actor, id, transaction);
      if (activity.archived && dto.action !== 'session')
        throw new BadRequestException('הפעילות בארכיון');
      const eventId = activity.event_id;
      if (dto.action === 'register') {
        if (!dto.userId) throw new BadRequestException();
        await this.auth.assertUserBelongsToBranch(
          dto.userId,
          activity.branch_id,
        );
        const roles = await this.db.query(
          'SELECT 1 FROM public.user_roles WHERE "userId"=:userId AND "roleId" IN (1,2) AND "deletedAt" IS NULL',
          { replacements: { userId: dto.userId }, type: QueryTypes.SELECT },
        );
        if (!roles.length)
          throw new BadRequestException('נדרש חניך או מתנדב קיים');
        return this.attendees.addAttendee(dto.userId, eventId, actor);
      }
      if (dto.action === 'unregister') {
        const attendee = await Attendee.findOne({
          where: { eventId, userId: dto.userId ?? null },
        });
        if (!attendee) throw new NotFoundException();
        return this.attendees.deleteAttendee(attendee.id);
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
      if (
        !dto.date ||
        Number(dto.date.slice(0, 4)) !== activity.activity_year ||
        !Number.isFinite(new Date(`${dto.date}T12:00:00Z`).getTime()) ||
        new Date(`${dto.date}T12:00:00Z`).toISOString().slice(0, 10) !==
          dto.date
      )
        throw new BadRequestException('תאריך אינו בשנת הפעילות');
      let [session] = await this.db.query<{ event_id: string }>(
        'SELECT event_id FROM public.recurring_sessions WHERE activity_id=:id AND session_date=:date',
        {
          replacements: { id, date: dto.date },
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      if (!session && dto.action === 'session') {
        if (activity.archived) throw new BadRequestException('הפעילות בארכיון');
        const event = await Event.create(
          {
            name: activity.name,
            branchId: activity.branch_id,
            startDate: new Date(`${dto.date}T12:00:00Z`),
            endDate: new Date(`${dto.date}T14:00:00Z`),
            eventType: 'playroom',
            audience: 'ALL',
            description: 'מפגש פעילות קבועה',
            recurringContainer: true,
            address: '',
          } as never,
          { transaction },
        );
        await this.db.query(
          'INSERT INTO public.recurring_sessions(activity_id,session_date,event_id) VALUES(:id,:date,:eventId)',
          {
            replacements: { id, date: dto.date, eventId: event.id },
            transaction,
          },
        );
        const roster = await Attendee.findAll({
          where: { eventId },
          transaction,
        });
        for (const member of roster)
          await Attendee.create(
            { eventId: event.id, userId: member.userId } as never,
            { transaction },
          );
        session = { event_id: event.id };
      }
      if (!session) throw new NotFoundException('יש ליצור מפגש תחילה');
      if (dto.action === 'attendance') {
        if (!dto.userId || typeof dto.present !== 'boolean')
          throw new BadRequestException();
        const attendee = await Attendee.findOne({
          where: { eventId: session.event_id, userId: dto.userId },
          transaction,
        });
        if (!attendee) throw new NotFoundException();
        await attendee.update(
          {
            checkedIn: dto.present,
            checkedInAt: dto.present ? new Date() : null,
            checkedInBy: actor.userId ?? actor.sub,
          },
          { transaction },
        );
      }
      return Attendee.findAll({
        where: { eventId: session.event_id },
        include: [{ association: 'user', attributes: ['id', 'name'] }],
        transaction,
      });
    });
  }
}
@Controller('recurring-activities')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(10000, 10001)
export class RecurringController {
  constructor(private service: RecurringService) {}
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
  providers: [RecurringService],
})
export class RecurringModule {}
