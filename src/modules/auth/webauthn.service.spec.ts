import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebAuthnService } from './webauthn.service';
import { JwtService } from '@nestjs/jwt';

describe('WebAuthnService security boundaries', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.WEBAUTHN_ENABLED = 'true';
    process.env.WEBAUTHN_RP_ID = 'localhost';
    process.env.WEBAUTHN_ORIGINS = 'http://localhost:5173';
    process.env.WEBAUTHN_CHALLENGE_TTL_SECONDS = '300';
    process.env.JWT_SECRET = 'test-session-secret';
    process.env.NATIONAL_ID_HASH_SECRET = 'test-national-id-hash-secret';
  });
  it('requires a trusted browser hint and an active credential without accepting the hint as a session', async () => {
    const db = { query: jest.fn().mockResolvedValue([{ id: 'credential' }]) };
    const users = {
      findByNationalIdHashForAuth: jest
        .fn()
        .mockResolvedValue({ id: 'account-a' }),
    };
    const service = new WebAuthnService(
      db as never,
      users as never,
      {} as never,
    );
    expect(await service.visibility('123456782', [])).toEqual({
      available: false,
    });
    expect(await service.visibility('123456782', ['forged'])).toEqual({
      available: false,
    });
    expect(users.findByNationalIdHashForAuth).not.toHaveBeenCalled();
    const { loginHint } = await service.list('account-a');
    expect(() =>
      new JwtService().verify(loginHint!, { secret: process.env.JWT_SECRET }),
    ).toThrow();
    expect(await service.visibility('123456782', [loginHint!])).toEqual({
      available: true,
    });
    users.findByNationalIdHashForAuth.mockResolvedValue({
      id: 'different-account',
    });
    expect(await service.visibility('123456782', [loginHint!])).toEqual({
      available: false,
    });
    users.findByNationalIdHashForAuth.mockResolvedValue({ id: 'account-a' });
    db.query.mockResolvedValue([]);
    expect(await service.visibility('123456782', [loginHint!])).toEqual({
      available: false,
    });
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('requires resident credentials and device user verification at registration', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('INSERT INTO public.webauthn_challenges')) {
          return [{ id: '11111111-1111-4111-8111-111111111111' }];
        }
        return [];
      }),
    };
    const users = {
      findByIdForAuth: jest.fn(async () => ({
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Test User',
        passwordHash: '$argon2id$test',
        mustChangePassword: false,
      })),
    };
    const service = new WebAuthnService(
      db as never,
      users as never,
      {} as never,
    );

    const result = await service.registrationOptions(
      '11111111-1111-4111-8111-111111111111',
    );

    expect(result.options.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      userVerification: 'required',
    });
    expect(result.options.rp.id).toBe('localhost');
    expect(result.challengeId).toBe('11111111-1111-4111-8111-111111111111');
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('expires_at'),
      expect.objectContaining({
        replacements: expect.objectContaining({ ttl: 300 }),
      }),
    );
  });

  it('rejects an origin that is outside the configured RP ID', async () => {
    process.env.WEBAUTHN_RP_ID = 'example.org';
    const service = new WebAuthnService(
      { query: jest.fn(async () => []) } as never,
      {
        findByIdForAuth: jest.fn(async () => ({
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Test',
          passwordHash: 'hash',
          mustChangePassword: false,
        })),
      } as never,
      {} as never,
    );

    await expect(
      service.registrationOptions('11111111-1111-4111-8111-111111111111'),
    ).rejects.toThrow('WEBAUTHN_RP_ID does not match configured origins');
  });

  it('does not issue authentication options from national ID alone without a credential', async () => {
    const service = new WebAuthnService(
      { query: jest.fn(async () => []) } as never,
      {
        findByNationalIdHashForAuth: jest.fn(async () => ({
          id: '11111111-1111-4111-8111-111111111111',
          passwordHash: 'hash',
        })),
      } as never,
      {} as never,
    );

    await expect(
      service.authenticationOptions('123456782'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('consumes each unexpired challenge atomically and only once', async () => {
    const hash = Buffer.alloc(32, 7);
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        {
          userId: '11111111-1111-4111-8111-111111111111',
          challengeHash: hash,
        },
      ])
      .mockResolvedValueOnce([]);
    const service = new WebAuthnService(
      { query } as never,
      {} as never,
      {} as never,
    );
    const consume = (
      service as unknown as {
        consumeChallenge(id: string, purpose: string): Promise<unknown>;
      }
    ).consumeChallenge.bind(service);

    await expect(
      consume('11111111-1111-4111-8111-111111111111', 'AUTHENTICATION'),
    ).resolves.toBeDefined();
    await expect(
      consume('11111111-1111-4111-8111-111111111111', 'AUTHENTICATION'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(query.mock.calls[0][0]).toContain('consumed_at IS NULL');
    expect(query.mock.calls[0][0]).toContain('expires_at>now()');
  });

  it('migration keeps credentials server-only and stores only public-key material', () => {
    const sql = readFileSync(
      join(process.cwd(), 'migrations', '048_webauthn_passkeys.sql'),
      'utf8',
    );
    expect(sql).toContain('public_key bytea NOT NULL');
    expect(sql).toContain('challenge_hash bytea NOT NULL');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL');
    expect(sql).toContain('WHERE consumed_at IS NULL');
    expect(sql).not.toMatch(
      /biometric_data|fingerprint_template|face_id_data/i,
    );
  });
});
