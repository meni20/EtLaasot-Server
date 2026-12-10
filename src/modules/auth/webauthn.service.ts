import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  Base64URLString,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  getBooleanEnv,
  getIntegerEnv,
  getOptionalEnv,
  getRequiredEnv,
} from 'src/config/env.util';
import UserService from '../user/user.service';
import { getNationalIdDetails } from '../user/national-id.util';
import AuthService from './auth.service';

type CredentialRow = {
  id: string;
  userId: string;
  credentialId: Base64URLString;
  publicKey: Buffer;
  counter: string | number;
  transports: AuthenticatorTransport[] | string;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
  label: string;
  createdAt: Date | string;
  lastUsedAt: Date | string | null;
};

type ChallengeRow = {
  userId: string;
  challengeHash: Buffer;
};

@Injectable()
export class WebAuthnService {
  constructor(
    @InjectConnection() private readonly db: Sequelize,
    private readonly users: UserService,
    private readonly auth: AuthService,
  ) {}

  isEnabled() {
    return getBooleanEnv('WEBAUTHN_ENABLED', false);
  }

  async list(userId: string) {
    if (!this.isEnabled()) return { enabled: false, credentials: [] };
    const credentials = await this.db.query<CredentialRow>(
      `SELECT id, label, device_type AS "deviceType", backed_up AS "backedUp",
              created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM public.webauthn_credentials
       WHERE user_id=:userId ORDER BY created_at DESC`,
      { replacements: { userId }, type: QueryTypes.SELECT, logging: false },
    );
    return {
      enabled: true,
      credentials,
      loginHint: credentials.length ? this.loginHint(userId) : undefined,
    };
  }

  private hintSecret() {
    return createHmac('sha256', getRequiredEnv('JWT_SECRET'))
      .update('passkey-visibility-only-v1')
      .digest('hex');
  }
  private loginHint(userId: string) {
    // A separate signing key prevents this UI hint from ever acting as a session JWT.
    return new JwtService().sign(
      { sub: userId },
      {
        secret: this.hintSecret(),
        audience: 'passkey-visibility',
        expiresIn: '30d',
        algorithm: 'HS256',
      },
    );
  }
  async visibility(identifier: string, hints: string[]) {
    if (!this.isEnabled()) return { available: false };
    const ids = new Set<string>();
    for (const hint of hints) {
      try {
        const payload = new JwtService().verify<{ sub: string }>(hint, {
          secret: this.hintSecret(),
          audience: 'passkey-visibility',
          algorithms: ['HS256'],
        });
        if (payload.sub) ids.add(payload.sub);
      } catch {
        /* Invalid or expired hints disclose nothing. */
      }
    }
    if (!ids.size) return { available: false };
    try {
      const { nationalIdHash } = getNationalIdDetails(identifier);
      const user = await this.users.findByNationalIdHashForAuth(nationalIdHash);
      if (!user || !ids.has(user.id)) return { available: false };
      return { available: (await this.credentialsForUser(user.id)).length > 0 };
    } catch {
      return { available: false };
    }
  }

  async registrationOptions(userId: string) {
    this.assertEnabled();
    const user = await this.users.findByIdForAuth(userId);
    if (!user?.passwordHash || user.mustChangePassword) {
      throw new BadRequestException('יש להשלים תחילה את הגדרת הסיסמה');
    }
    const credentials = await this.credentialsForUser(userId);
    const options = await generateRegistrationOptions({
      rpName: getOptionalEnv('WEBAUTHN_RP_NAME') || 'עת לעשות',
      rpID: this.rpId(),
      userID: this.uuidBytes(userId),
      userName: userId,
      userDisplayName: user.name || 'משתמש עת לעשות',
      attestationType: 'none',
      timeout: 60_000,
      excludeCredentials: credentials.map((credential) => ({
        id: credential.credentialId,
        transports: this.transports(credential.transports),
      })),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
      preferredAuthenticatorType: 'localDevice',
    });
    const challengeId = await this.storeChallenge(
      userId,
      'REGISTRATION',
      options.challenge,
    );
    return { challengeId, options };
  }

  async verifyRegistration(
    userId: string,
    challengeId: string,
    response: RegistrationResponseJSON,
    label?: string,
  ) {
    this.assertEnabled();
    const challenge = await this.consumeChallenge(
      challengeId,
      'REGISTRATION',
      userId,
    );
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: (received) =>
          this.hashMatches(received, challenge.challengeHash),
        expectedOrigin: this.origins(),
        expectedRPID: this.rpId(),
        requireUserPresence: true,
        requireUserVerification: true,
      });
    } catch {
      throw new BadRequestException('אימות מפתח הגישה נכשל');
    }
    if (!verification.verified || !verification.registrationInfo.userVerified) {
      throw new BadRequestException('אימות מפתח הגישה נכשל');
    }
    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;
    const transports = response.response.transports ?? [];
    try {
      const [stored] = await this.db.query<{ id: string }>(
        `INSERT INTO public.webauthn_credentials
          (user_id, credential_id, public_key, counter, transports, device_type, backed_up, label)
         VALUES (:userId, :credentialId, :publicKey, :counter,
                 CAST(ARRAY[:transports] AS text[]),
                 :deviceType, :backedUp, :label)
         RETURNING id`,
        {
          replacements: {
            userId,
            credentialId: credential.id,
            publicKey: Buffer.from(credential.publicKey),
            counter: credential.counter,
            transports,
            deviceType: credentialDeviceType,
            backedUp: credentialBackedUp,
            label: this.safeLabel(label),
          },
          type: QueryTypes.SELECT,
          logging: false,
        },
      );
      return {
        verified: true,
        credentialId: stored?.id,
        loginHint: this.loginHint(userId),
      };
    } catch {
      throw new BadRequestException('מפתח הגישה כבר רשום או אינו תקין');
    }
  }

  async authenticationOptions(identifier: string,hints:string[]=[]) {
    this.assertEnabled();
    if(!(await this.visibility(identifier,hints)).available)throw this.invalidAuthentication();
    let nationalIdHash: string;
    try {
      nationalIdHash = getNationalIdDetails(identifier).nationalIdHash;
    } catch {
      throw this.invalidAuthentication();
    }
    const user = await this.users.findByNationalIdHashForAuth(nationalIdHash);
    if (!user?.passwordHash) throw this.invalidAuthentication();
    const credentials = await this.credentialsForUser(user.id);
    if (credentials.length === 0) throw this.invalidAuthentication();

    const options = await generateAuthenticationOptions({
      rpID: this.rpId(),
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials: credentials.map((credential) => ({
        id: credential.credentialId,
        transports: this.transports(credential.transports),
      })),
    });
    const challengeId = await this.storeChallenge(
      user.id,
      'AUTHENTICATION',
      options.challenge,
    );
    return { challengeId, options };
  }

  async verifyAuthentication(
    challengeId: string,
    response: AuthenticationResponseJSON,
  ) {
    this.assertEnabled();
    const challenge = await this.consumeChallenge(
      challengeId,
      'AUTHENTICATION',
    );
    const [credential] = await this.db.query<CredentialRow>(
      `SELECT id, user_id AS "userId", credential_id AS "credentialId",
              public_key AS "publicKey", counter, transports,
              device_type AS "deviceType", backed_up AS "backedUp",
              label, created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM public.webauthn_credentials
       WHERE user_id=:userId AND credential_id=:credentialId`,
      {
        replacements: { userId: challenge.userId, credentialId: response.id },
        type: QueryTypes.SELECT,
        logging: false,
      },
    );
    if (!credential) throw this.invalidAuthentication();

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (received) =>
          this.hashMatches(received, challenge.challengeHash),
        expectedOrigin: this.origins(),
        expectedRPID: this.rpId(),
        requireUserVerification: true,
        credential: {
          id: credential.credentialId,
          publicKey: new Uint8Array(credential.publicKey),
          counter: Number(credential.counter),
          transports: this.transports(credential.transports),
        },
      });
    } catch {
      throw this.invalidAuthentication();
    }
    if (
      !verification.verified ||
      !verification.authenticationInfo.userVerified
    ) {
      throw this.invalidAuthentication();
    }

    const [, updated] = await this.db.query(
      `UPDATE public.webauthn_credentials
       SET counter=:newCounter, last_used_at=now(), updated_at=now(),
           backed_up=:backedUp, device_type=:deviceType
       WHERE id=:id AND counter=:oldCounter`,
      {
        replacements: {
          id: credential.id,
          oldCounter: Number(credential.counter),
          newCounter: verification.authenticationInfo.newCounter,
          backedUp: verification.authenticationInfo.credentialBackedUp,
          deviceType: verification.authenticationInfo.credentialDeviceType,
        },
        type: QueryTypes.UPDATE,
        logging: false,
      },
    );
    if (updated !== 1) throw this.invalidAuthentication();
    return this.auth.issueSessionForUserId(challenge.userId);
  }

  async remove(userId: string, credentialId: string) {
    this.assertEnabled();
    const deleted = await this.db.query<{ id: string }>(
      `DELETE FROM public.webauthn_credentials
       WHERE id=:credentialId AND user_id=:userId RETURNING id`,
      {
        replacements: { credentialId, userId },
        type: QueryTypes.SELECT,
        logging: false,
      },
    );
    if (deleted.length !== 1) throw new NotFoundException();
    return { ok: true };
  }

  private async credentialsForUser(userId: string) {
    return this.db.query<CredentialRow>(
      `SELECT id, user_id AS "userId", credential_id AS "credentialId",
              public_key AS "publicKey", counter, transports,
              device_type AS "deviceType", backed_up AS "backedUp",
              label, created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM public.webauthn_credentials WHERE user_id=:userId ORDER BY created_at DESC`,
      { replacements: { userId }, type: QueryTypes.SELECT, logging: false },
    );
  }

  private async storeChallenge(
    userId: string,
    purpose: 'REGISTRATION' | 'AUTHENTICATION',
    challenge: string,
  ) {
    const ttl = Math.min(
      600,
      Math.max(60, getIntegerEnv('WEBAUTHN_CHALLENGE_TTL_SECONDS', 300)),
    );
    const [row] = await this.db.query<{ id: string }>(
      `WITH expired AS (
         DELETE FROM public.webauthn_challenges
         WHERE expires_at < now() - interval '1 day'
       )
       INSERT INTO public.webauthn_challenges
         (user_id, purpose, challenge_hash, expires_at)
       VALUES (:userId, :purpose, :hash, now() + (:ttl * interval '1 second'))
       RETURNING id`,
      {
        replacements: {
          userId,
          purpose,
          hash: this.challengeHash(challenge),
          ttl,
        },
        type: QueryTypes.SELECT,
        logging: false,
      },
    );
    if (!row?.id) throw new BadRequestException('לא ניתן להתחיל אימות');
    return row.id;
  }

  private async consumeChallenge(
    id: string,
    purpose: 'REGISTRATION' | 'AUTHENTICATION',
    userId?: string,
  ) {
    const [row] = await this.db.query<ChallengeRow>(
      `UPDATE public.webauthn_challenges
       SET consumed_at=now()
       WHERE id=:id AND purpose=:purpose AND consumed_at IS NULL
         AND expires_at>now() ${userId ? 'AND user_id=:userId' : ''}
       RETURNING user_id AS "userId", challenge_hash AS "challengeHash"`,
      {
        replacements: { id, purpose, ...(userId ? { userId } : {}) },
        type: QueryTypes.SELECT,
        logging: false,
      },
    );
    if (!row) throw new BadRequestException('בקשת האימות פגה או כבר נוצלה');
    return row;
  }

  private origins() {
    const origins = (getOptionalEnv('WEBAUTHN_ORIGINS') || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (origins.length === 0) throw new Error('WEBAUTHN_ORIGINS is required');
    for (const origin of origins) {
      const parsed = new URL(origin);
      const local = ['localhost', '127.0.0.1'].includes(parsed.hostname);
      if (
        (!local && parsed.protocol !== 'https:') ||
        parsed.origin !== origin
      ) {
        throw new Error('Invalid WEBAUTHN_ORIGINS value');
      }
    }
    return origins;
  }

  private rpId() {
    const value = (getOptionalEnv('WEBAUTHN_RP_ID') || '').trim();
    if (!value || value.includes('://') || value.includes('/')) {
      throw new Error('Invalid WEBAUTHN_RP_ID');
    }
    if (
      !this.origins().every((origin) => {
        const hostname = new URL(origin).hostname;
        return hostname === value || hostname.endsWith(`.${value}`);
      })
    ) {
      throw new Error('WEBAUTHN_RP_ID does not match configured origins');
    }
    return value;
  }

  private assertEnabled() {
    if (!this.isEnabled()) throw new NotFoundException();
  }

  private challengeHash(challenge: string) {
    return createHash('sha256').update(challenge, 'utf8').digest();
  }

  private hashMatches(challenge: string, expected: Buffer) {
    const actual = this.challengeHash(challenge);
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }

  private transports(value: AuthenticatorTransport[] | string) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    if (value.startsWith('{')) {
      return value
        .slice(1, -1)
        .split(',')
        .filter(Boolean) as AuthenticatorTransport[];
    }
    try {
      return JSON.parse(value) as AuthenticatorTransport[];
    } catch {
      return [];
    }
  }

  private safeLabel(value?: string) {
    const label = String(value || 'מפתח גישה במכשיר')
      .trim()
      .slice(0, 100);
    return label || 'מפתח גישה במכשיר';
  }

  private uuidBytes(value: string) {
    const hex = value.replace(/-/g, '');
    if (!/^[a-f0-9]{32}$/i.test(hex)) throw new BadRequestException();
    return new Uint8Array(Buffer.from(hex, 'hex'));
  }

  private invalidAuthentication() {
    return new UnauthorizedException('invalid credentials');
  }
}
