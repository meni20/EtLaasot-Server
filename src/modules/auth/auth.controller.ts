import { LoginRateLimitGuard } from './login-rate-limit.guard';
import AuthService from './auth.service';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  IsArray,
  ArrayMaxSize,
} from 'class-validator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import type { Response } from 'express';
import { useSecureCookies } from 'src/config/env.util';
import { AllowPasswordChangeRequired } from './decorators/allow-password-change-required.decorator';
import { AllowRegistrationAccess } from '../parent-registration/registration-request-access';
import { WebAuthnService } from './webauthn.service';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

class LoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  identifier: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  password: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  recaptchaToken?: string;
}

class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  currentPassword: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  newPassword: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  confirmPassword: string;
}

class PasskeyAuthenticationOptionsDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  identifier: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({each:true}) @MaxLength(1024,{each:true}) hints?:string[];
}
class PasskeyVisibilityDto {
  @IsString() @IsNotEmpty() @MaxLength(32) identifier:string;
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(1024, { each: true })
  hints: string[];
}

class PasskeyRegistrationVerifyDto {
  @IsUUID()
  challengeId: string;

  @IsObject()
  response: RegistrationResponseJSON;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}

class PasskeyAuthenticationVerifyDto {
  @IsUUID()
  challengeId: string;

  @IsObject()
  response: AuthenticationResponseJSON;
}

@Controller('auth')
export default class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly webAuthn: WebAuthnService,
  ) {}

  @Post('passkeys/visibility')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(LoginRateLimitGuard)
  passkeyVisibility(@Body() body: PasskeyVisibilityDto) {
    return this.webAuthn.visibility(body.identifier, body.hints);
  }

  @Post('login')
  @UseGuards(LoginRateLimitGuard)
  async login(
    @Body() body: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(
      body.identifier,
      body.password,
      body.recaptchaToken,
    );

    this.setSessionCookie(res, result.token);

    return {
      token: result.token,
      roles: result.roles,
      activeBranch: result.activeBranch,
      mustChangePassword: result.mustChangePassword,
    };
  }

  @Post('logout')
  logout(@Res({ passthrough: true }) res: Response) {
    const crossSite = useSecureCookies();

    res.clearCookie('access_token', {
      httpOnly: true,
      sameSite: crossSite ? 'none' : 'lax',
      secure: crossSite,
      path: '/',
    });

    return { ok: true };
  }

  @Post('passkeys/authentication/options')
  @UseGuards(LoginRateLimitGuard)
  passkeyAuthenticationOptions(@Body() body: PasskeyAuthenticationOptionsDto) {
    return this.webAuthn.authenticationOptions(body.identifier,body.hints??[]);
  }

  @Post('passkeys/authentication/verify')
  @UseGuards(LoginRateLimitGuard)
  async passkeyAuthenticationVerify(
    @Body() body: PasskeyAuthenticationVerifyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.webAuthn.verifyAuthentication(
      body.challengeId,
      body.response,
    );
    this.setSessionCookie(res, result.token);
    return result;
  }

  @Get('passkeys')
  @AllowRegistrationAccess()
  @AllowPasswordChangeRequired()
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(JwtAuthGuard)
  passkeys(@Req() req: any) {
    return this.webAuthn.list(req.user.userId);
  }

  @Post('passkeys/registration/options')
  @AllowRegistrationAccess()
  @AllowPasswordChangeRequired()
  @UseGuards(JwtAuthGuard)
  passkeyRegistrationOptions(@Req() req: any) {
    return this.webAuthn.registrationOptions(req.user.userId);
  }

  @Post('passkeys/registration/verify')
  @AllowRegistrationAccess()
  @AllowPasswordChangeRequired()
  @UseGuards(JwtAuthGuard)
  passkeyRegistrationVerify(
    @Req() req: any,
    @Body() body: PasskeyRegistrationVerifyDto,
  ) {
    return this.webAuthn.verifyRegistration(
      req.user.userId,
      body.challengeId,
      body.response,
      body.label,
    );
  }

  @Delete('passkeys/:credentialId')
  @AllowRegistrationAccess()
  @AllowPasswordChangeRequired()
  @UseGuards(JwtAuthGuard)
  removePasskey(@Req() req: any, @Param('credentialId') credentialId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(credentialId)) {
      throw new BadRequestException('מזהה מפתח גישה אינו תקין');
    }
    return this.webAuthn.remove(req.user.userId, credentialId);
  }

  @Get('me')
  @AllowRegistrationAccess()
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(JwtAuthGuard)
  @AllowPasswordChangeRequired()
  getMe(@Req() req: any) {
    const { sub: _sub, ...user } = req.user;
    return user;
  }

  @Patch('change-password')
  @AllowRegistrationAccess()
  @UseGuards(JwtAuthGuard)
  @AllowPasswordChangeRequired()
  async changePassword(
    @Body() body: ChangePasswordDto,
    @Req() req: any,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.changePassword(
      req.user.userId,
      body.currentPassword,
      body.newPassword,
      body.confirmPassword,
    );
    this.setSessionCookie(res, result.token);
    return result;
  }

  private setSessionCookie(res: Response, token: string) {
    const crossSite = useSecureCookies();

    res.cookie('access_token', token, {
      httpOnly: true,
      sameSite: crossSite ? 'none' : 'lax',
      secure: crossSite,
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
    });
  }
}
