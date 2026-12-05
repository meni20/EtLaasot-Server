import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  AssociationDocumentController,
  AssociationDocumentService,
} from './association-document.module';
import { documentName, validateFile, MAX_SIZE } from './document.validation';

describe('shared association documents', () => {
  const guard = new RolesGuard(new Reflector());
  function allowed(method: string, roleId: number) {
    return guard.canActivate({
      getHandler: () => AssociationDocumentController.prototype[method],
      getClass: () => AssociationDocumentController,
      switchToHttp: () => ({
        getRequest: () => ({ user: { roles: [{ roleId }] } }),
      }),
    } as never);
  }
  it('allows both admin roles to read and only super admins to mutate', () => {
    for (const method of ['list', 'view', 'download']) {
      expect(allowed(method, 10000)).toBe(true);
      expect(allowed(method, 10001)).toBe(true);
      expect(allowed(method, 1)).toBe(false);
    }
    for (const method of ['upload', 'replace', 'rename', 'remove']) {
      expect(allowed(method, 10000)).toBe(false);
      expect(allowed(method, 10001)).toBe(true);
      expect(allowed(method, 2)).toBe(false);
    }
  });
  it('rejects empty, oversized, mismatched and executable uploads', async () => {
    await expect(validateFile()).rejects.toThrow();
    const file = {
      originalname: 'test.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('not a pdf'),
      size: 9,
    };
    await expect(validateFile(file as Express.Multer.File)).rejects.toThrow();
    await expect(
      validateFile({
        ...file,
        buffer: Buffer.alloc(MAX_SIZE + 1),
        size: MAX_SIZE + 1,
      } as Express.Multer.File),
    ).rejects.toThrow();
    await expect(
      validateFile({
        ...file,
        originalname: 'test.html',
        mimetype: 'text/html',
      } as Express.Multer.File),
    ).rejects.toThrow();
    expect(() => documentName('../test.pdf')).toThrow();
    expect(() => documentName(' ')).toThrow();
  });
  it('does not overwrite an object when a replacement races another write', async () => {
    const remove = jest.fn(async () => ({ error: null }));
    const upload = jest.fn(async () => ({ error: null }));
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ id: 'id', path: 'old.pdf' }])
        .mockResolvedValueOnce([]),
    };
    const service = new AssociationDocumentService(db as never);
    jest
      .spyOn(service as never, 'bucket' as never)
      .mockResolvedValue({ upload, remove } as never);
    const buffer = Buffer.from('%PDF-1.7\n' + 'x'.repeat(100));
    await expect(
      service.upload(
        {
          originalname: 'test.pdf',
          mimetype: 'application/pdf',
          buffer,
          size: buffer.length,
        } as Express.Multer.File,
        'id',
      ),
    ).rejects.toThrow();
    expect(upload).toHaveBeenCalledWith(
      expect.any(String),
      buffer,
      expect.objectContaining({ upsert: false }),
    );
    expect(remove).toHaveBeenCalledWith([
      expect.not.stringMatching(/^old.pdf$/),
    ]);
  });
});
