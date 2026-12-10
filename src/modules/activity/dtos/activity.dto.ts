import {
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  IsBoolean,
  IsUUID,
  ValidateIf,
} from 'class-validator';
import { VolunteerActivityStatus } from '../activity.constants';

export class StartVolunteerActivityDto {
  @ValidateIf((dto) => !dto.recurringActivityId)
  @IsString()
  @IsNotEmpty()
  eventId: string;

  @IsOptional() @IsUUID() recurringActivityId?: string;
  @ValidateIf((dto) => !!dto.recurringActivityId) @IsUUID() requestId?: string;
  @IsOptional() @IsBoolean() confirmTrainee?: boolean;

  @IsString()
  @IsNotEmpty()
  traineeId: string;
}

export class EndVolunteerActivityDto {
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  notes?: string;
}

export class VolunteerActivityHistoryQueryDto {
  @IsOptional()
  @IsString()
  limit?: string;
}

export class VolunteerActivityAdminQueryDto {
  @IsOptional()
  @IsString()
  volunteerId?: string;

  @IsOptional()
  @IsString()
  traineeId?: string;

  @IsOptional()
  @IsString()
  eventId?: string;

  @IsOptional()
  @IsString()
  branchId?: string;

  @IsOptional()
  @IsEnum(VolunteerActivityStatus)
  status?: VolunteerActivityStatus;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;
}
