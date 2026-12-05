import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

export const MAX_SIZE = 10 * 1024 * 1024;
export const FORMATS: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function documentName(value: string) {
  const name = String(value ?? '')
    .normalize('NFC')
    .trim();
  if (
    !name ||
    name.length > 200 ||
    /[\x00-\x1f\x7f/\\<>\u202a-\u202e\u2066-\u2069]/.test(name)
  ) {
    throw new BadRequestException('שם קובץ אינו תקין');
  }
  return name;
}

// Multipart headers arrive through Busboy as Latin-1. Decode only when the
// bytes form valid UTF-8, preserving callers that already supply Unicode.
export function uploadFilename(value: string) {
  if ([...value].some((char) => char.charCodeAt(0) > 255))
    return documentName(value);
  const bytes = Buffer.from(value, 'latin1');
  const decoded = bytes.toString('utf8');
  return documentName(
    Buffer.from(decoded, 'utf8').equals(bytes) ? decoded : value,
  );
}

export async function validateFile(file?: Express.Multer.File) {
  if (!file?.buffer?.length || file.size !== file.buffer.length)
    throw new BadRequestException('יש לבחור קובץ');
  if (file.size > MAX_SIZE)
    throw new PayloadTooLargeException('גודל הקובץ המרבי הוא 10 MB');
  const name = uploadFilename(file.originalname);
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  const mime = FORMATS[extension];
  if (!mime || file.mimetype !== mime)
    throw new BadRequestException('סוג הקובץ אינו נתמך');
  const { fileTypeFromBuffer } = await import('file-type');
  const detected = await fileTypeFromBuffer(file.buffer).catch(() => undefined);
  // Legacy Office shares the compound-file signature. Extension and MIME must
  // still agree. OOXML is identified by its package contents by file-type.
  const legacy = ['doc', 'xls'].includes(extension) && detected?.ext === 'cfb';
  if (detected?.mime !== mime && !legacy)
    throw new BadRequestException('תוכן הקובץ אינו תואם לסוגו');
  return { name, extension, mime, size: file.size };
}
