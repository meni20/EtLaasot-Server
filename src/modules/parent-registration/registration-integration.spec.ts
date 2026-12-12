import {
  RegistrationIntegrationService,
  isAllowedDocumentsBaseUrl,
  isExpectedDevServiceRoleKey,
  isVerifiedRailwayDevRuntime,
  submittedEvidence,
  safeRenderFields,
  supportedRegistrationSignatureHash,
  supportedEvidenceContentHash,
  supportedVolunteerSignatureHash,
} from './registration-integration.service';
import { registrationRenderRequest } from './registration-render.contract';
import { fictionalRegistration } from './registration.test-fixtures';
import { contentHash, signatureContentHash } from './registration.validation';
import {
  legacyVolunteerScopeHash,
  volunteerScopeHash,
} from '../parent-admission/volunteer.validation';
import type { VolunteerData } from '../parent-admission/volunteer.contract';
import { PDFDocument } from 'pdf-lib';
describe('Phase 5 private integration safety (offline)', () => {
  const original = { ...process.env };
  const serviceRoleKey = [
    'header',
    Buffer.from(
      JSON.stringify({
        ref: 'vlysppqfozfiwcmsyban',
        role: 'service_role',
        exp: 4_102_444_800,
      }),
    ).toString('base64url'),
    'signature',
  ].join('.');
  const setDevDatabaseEnv = () => {
    process.env.SUPABASE_URL = 'https://vlysppqfozfiwcmsyban.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRoleKey;
    process.env.DB_HOST = 'aws-0-eu-central-1.pooler.supabase.com';
    process.env.DB_PORT = '5432';
    process.env.DB_NAME = 'postgres';
    process.env.DB_USER = 'etlaasot_app.vlysppqfozfiwcmsyban';
    process.env.DB_SSL = 'true';
  };
  it('records safe Documents field paths without echoing provider bodies or values', () => {
    expect(
      safeRenderFields([
        'parents.parent1.phone',
        'emergencyContact.phone',
        'medical.medications.0.name',
        'secret-value',
        'https://private-provider/key',
        'parents.123456782.phone',
      ]),
    ).toEqual([
      'parents.parent1.phone',
      'emergencyContact.phone',
      'medical.medications.0.name',
    ]);
    expect(safeRenderFields({ phone: 'sensitive-value' })).toEqual([]);
  });
  afterEach(() => {
    process.env = { ...original };
  });
  it('rejects missing volunteer renewal signatures before accessing private storage or rendering', async () => {
    const service = new RegistrationIntegrationService({} as never);
    const download = jest.spyOn(service, 'download');
    await expect(
      service.renderVolunteerPdf('renewal', 'synthetic', {}, [], {
        reference: 'synthetic',
        branch: 'Fictional',
        submittedAt: '2026-11-12T10:00:00Z',
        declarations: [],
      }),
    ).rejects.toThrow('Verified volunteer signature is missing');
    expect(download).not.toHaveBeenCalled();
  });
  it('fails closed without explicit local integration configuration before any DB query', async () => {
    delete process.env.PARENT_REGISTRATION_INTEGRATION_ENABLED;
    const db = { query: jest.fn() },
      s = new RegistrationIntegrationService(db as never);
    await expect(s.attest()).rejects.toThrow();
    expect(db.query).not.toHaveBeenCalled();
  });
  it('accepts the verified DEV runtime without a fictional branch allowlist', async () => {
    process.env.PARENT_REGISTRATION_INTEGRATION_ENABLED = 'true';
    process.env.NODE_ENV = 'development';
    setDevDatabaseEnv();
    process.env.DB_SYNC = 'false';
    process.env.DB_LOGGING = 'false';
    delete process.env.RAILWAY_ENVIRONMENT_ID;
    delete process.env.PARENT_REGISTRATION_LOCAL_TEST_BRANCHES;
    const db = { query: jest.fn().mockResolvedValue([{ ok: true }]) };
    const s = new RegistrationIntegrationService(db as never);
    await expect(s.attest()).resolves.toBeUndefined();
    expect(db.query).toHaveBeenCalledTimes(1);
    process.env.NODE_ENV = 'production';
    await expect(s.attest()).rejects.toThrow();
    expect(db.query).toHaveBeenCalledTimes(1);
    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://tmlnuqrwhdeplpeuuvwv.supabase.co';
    await expect(s.attest()).rejects.toThrow();
    expect(db.query).toHaveBeenCalledTimes(1);
  });
  it('accepts only the exact Railway DEV identity and private Documents endpoint', async () => {
    process.env.PARENT_REGISTRATION_INTEGRATION_ENABLED = 'true';
    process.env.NODE_ENV = 'development';
    process.env.BRANCH_NAME = 'dev';
    process.env.RAILWAY_PROJECT_ID = 'e950a261-d932-48c2-bc19-86287cb374ef';
    process.env.RAILWAY_ENVIRONMENT_ID = '6b2b0ac3-9131-454c-9a42-4df26937f521';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'dev';
    setDevDatabaseEnv();
    process.env.DB_SYNC = 'false';
    process.env.DB_LOGGING = 'false';
    const db = { query: jest.fn().mockResolvedValue([{ ok: true }]) };
    const service = new RegistrationIntegrationService(db as never);
    expect(isVerifiedRailwayDevRuntime()).toBe(true);
    expect(
      isAllowedDocumentsBaseUrl(
        'http://etlaasot-documents.railway.internal:3000/',
      ),
    ).toBe(true);
    expect(
      isAllowedDocumentsBaseUrl('https://etlaasot-documents.railway.internal/'),
    ).toBe(false);
    expect(
      isAllowedDocumentsBaseUrl('http://other-service.railway.internal:3000/'),
    ).toBe(false);
    await expect(service.attest()).resolves.toBeUndefined();
    process.env.DB_HOST = 'production.example.invalid';
    await expect(service.attest()).rejects.toThrow();
    process.env.DB_HOST = 'aws-0-eu-central-1.pooler.supabase.com';
    expect(isExpectedDevServiceRoleKey(serviceRoleKey)).toBe(true);
    expect(isExpectedDevServiceRoleKey('invalid')).toBe(false);
    process.env.RAILWAY_ENVIRONMENT_ID = 'production-environment';
    expect(isVerifiedRailwayDevRuntime()).toBe(false);
    expect(
      isAllowedDocumentsBaseUrl(
        'http://etlaasot-documents.railway.internal:3000/',
      ),
    ).toBe(false);
    await expect(service.attest()).rejects.toThrow();
    expect(db.query).toHaveBeenCalledTimes(1);
  });
  it('attests the private Documents network and shared key without rendering data', async () => {
    process.env.PARENT_REGISTRATION_INTEGRATION_ENABLED = 'true';
    process.env.NODE_ENV = 'development';
    setDevDatabaseEnv();
    process.env.DB_SYNC = 'false';
    process.env.DB_LOGGING = 'false';
    process.env.REGISTRATION_DOCUMENTS_URL = 'http://127.0.0.1:3285/';
    process.env.REGISTRATION_DOCUMENTS_API_KEY = '0123456789abcdef'.repeat(4);
    delete process.env.RAILWAY_ENVIRONMENT_ID;
    const db = { query: jest.fn().mockResolvedValue([{ ok: true }]) };
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(null, { status: 400 }));
    const service = new RegistrationIntegrationService(db as never);
    await expect(service.attestDocuments()).resolves.toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:3285/internal/documents/render'),
      expect.objectContaining({ method: 'POST', body: '{}' }),
    );
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(service.attestDocuments()).rejects.toThrow();
    fetchSpy.mockRestore();
  });
  it('rejects empty and oversized files before decoding or storing bytes', async () => {
    const s = new RegistrationIntegrationService({} as never);
    await expect(
      s.inspect(Buffer.alloc(0), 'PHYSICIAN_SUMMARY'),
    ).rejects.toThrow();
    await expect(
      s.inspect(Buffer.alloc(10 * 1024 * 1024 + 1), 'SIGNATURE'),
    ).rejects.toThrow();
  });
  it('accepts exact legacy signature hashes without accepting forged or changed content', () => {
    const trainee = fictionalRegistration(false);
    expect(
      supportedRegistrationSignatureHash(
        trainee,
        'parent1',
        contentHash(trainee),
      ),
    ).toBe(true);
    expect(
      supportedRegistrationSignatureHash(
        trainee,
        'parent1',
        signatureContentHash(trainee, 'parent1'),
      ),
    ).toBe(true);
    expect(
      supportedRegistrationSignatureHash(trainee, 'parent1', 'a'.repeat(64)),
    ).toBe(false);
    const signedHash = contentHash(trainee);
    expect(supportedEvidenceContentHash(null, signedHash)).toBe(true);
    expect(supportedEvidenceContentHash(undefined, signedHash)).toBe(true);
    expect(supportedEvidenceContentHash(signedHash, signedHash)).toBe(true);
    expect(supportedEvidenceContentHash('a'.repeat(64), signedHash)).toBe(false);
    const volunteer = {
      volunteer: {
        firstName: 'בדיקה',
        lastName: 'מערכת',
        nationalId: '123456782',
      },
      agreements: { version: 'volunteer-v1', volunteerAccepted: true },
    } as VolunteerData;
    const purpose = 'VOLUNTEER_AGREEMENT';
    expect(
      supportedVolunteerSignatureHash(
        volunteer,
        purpose,
        legacyVolunteerScopeHash(volunteer, purpose),
      ),
    ).toBe(true);
    expect(
      supportedVolunteerSignatureHash(
        volunteer,
        purpose,
        volunteerScopeHash(volunteer, purpose),
      ),
    ).toBe(true);
    expect(
      supportedVolunteerSignatureHash(volunteer, purpose, 'b'.repeat(64)),
    ).toBe(false);
  });
  it('accepts a valid PDF with trailing data after its final EOF marker', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 400]);
    const bytes = Buffer.concat([
      Buffer.from(await pdf.save()),
      Buffer.alloc(4096, 0x20),
    ]);
    const service = new RegistrationIntegrationService({} as never);

    await expect(service.inspect(bytes, 'PHYSICIAN_SUMMARY')).resolves.toEqual({
      mimeType: 'application/pdf',
      extension: 'pdf',
    });
  });
  it('rejects a malformed file that only resembles a PDF envelope', async () => {
    const service = new RegistrationIntegrationService({} as never);
    const malformed = Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
    );

    await expect(
      service.inspect(malformed, 'PHYSICIAN_SUMMARY'),
    ).rejects.toMatchObject({
      response: {
        code: 'INVALID_PDF',
        message: 'קובץ ה-PDF פגום או אינו נתמך. יש לבחור קובץ PDF תקין.',
      },
    });
  });
  it('never returns unsent draft attachments to a reviewer', () => {
    const docs = [
      { id: 'draft', versionId: null },
      { id: 'medical', versionId: null },
      { id: 'signature', versionId: null },
      { id: 'pdf', versionId: 'v1' },
      { id: 'foreign-version', versionId: 'v2' },
    ];
    const versions = [
      {
        id: 'v1',
        formData: {
          medical: { physicianSummaryDocumentId: 'medical' },
          signatures: {
            parent1: {
              documentId: 'signature',
              contentHash: 'hash',
              signedAt: 'date',
            },
          },
        },
      },
    ];
    expect(submittedEvidence(docs, versions).map((d) => d.id)).toEqual([
      'medical',
      'signature',
      'pdf',
    ]);
    expect(submittedEvidence(docs, [])).toEqual([]);
  });
  it('maps neutral parents with independent IDs/images/dates and retains all known fields', () => {
    const data = fictionalRegistration(true);
    data.trainee!.siblings = 2;
    const payload = registrationRenderRequest(
      data,
      {
        reference: 'version',
        branch: 'test',
        year: 'year',
        date: '2026-10-22',
      },
      { parent1: 'image-1', parent2: 'image-2' },
    );
    expect(payload.parents.parent1!.nationalId).toBe(data.parent1!.nationalId);
    expect(payload.parents.parent2!.nationalId).toBe(data.parent2!.nationalId);
    expect(payload.signatures.parent1.image).toBe('image-1');
    expect(payload.signatures.parent2!.image).toBe('image-2');
    expect(payload.signatures.parent1.signedAt).toBe(
      data.signatures!.parent1!.signedAt,
    );
    expect(payload.trainee.email).toBe(data.trainee!.email);
    expect(payload.medical.participationRestricted).toBe(
      data.medical!.participationRestricted,
    );
    expect(payload.medical.hasFoodAllergies).toBe(
      data.medical!.hasFoodAllergies,
    );
    expect(payload.trainee.pantsSize).toBe(data.trainee!.pantsSize);
    expect(JSON.stringify(payload)).not.toContain('storagePath');
    expect(JSON.stringify(payload)).not.toContain('sessionToken');
  });
  it('pads parent and signer national IDs only in the Documents payload', () => {
    const data = fictionalRegistration(false);
    data.parent1!.nationalId = '00018';
    const payload = registrationRenderRequest(
      data,
      {
        reference: 'version',
        branch: 'test',
        year: 'year',
        date: '2026-11-22',
      },
      { parent1: 'image' },
    );
    expect(payload.parents.parent1!.nationalId).toBe('000000018');
    expect(payload.signatures.parent1.nationalId).toBe('000000018');
    expect(data.parent1!.nationalId).toBe('00018');
  });
  it('does not invent negative mobility/developmental diagnoses when the source did not collect them', () => {
    const data = fictionalRegistration(false);
    data.medical!.hasToiletingDifficulties = true;
    data.medical!.toiletingDetails = 'Fictional toileting details';
    const payload = registrationRenderRequest(
      data,
      {
        reference: 'version',
        branch: 'test',
        year: 'year',
        date: '2026-10-22',
      },
      { parent1: 'image' },
    );
    expect(payload.medical.mobilityDifficulty).toBeNull();
    expect(payload.medical.toiletingDifficulty).toBe(true);
    expect(payload.developmental.autismPdd).toBeNull();
    expect(payload.developmental.intellectualDisability).toBeNull();
    expect(payload.developmental.other).toContain(data.development!.level);
    expect(payload.signatures.parent2).toBeUndefined();
    expect(payload.parents.parent2).toBeUndefined();
  });
});

it('maps a single health fund for new drafts while preserving legacy physician details', () => {
  const data = fictionalRegistration(false);
  delete data.trainee!.phone;
  delete data.trainee!.pantsSize;
  delete data.medical!.physicianHealthFund;
  const context = {
    reference: 'version',
    branch: 'test',
    year: 'year',
    date: '2026-11-10',
  };
  const payload = registrationRenderRequest(data, context, {
    parent1: 'image',
  });
  expect(payload.physician.healthFund).toBe(data.trainee!.healthFund);
  expect(payload.trainee.phone).toBeUndefined();
  expect(payload.trainee.pantsSize).toBeUndefined();
  data.medical!.physicianHealthFund = 'legacy clinic detail';
  expect(
    registrationRenderRequest(data, context, { parent1: 'image' }).physician
      .healthFund,
  ).toBe('legacy clinic detail');
});
