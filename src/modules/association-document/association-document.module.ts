import {
  Module,
  Injectable,
  ServiceUnavailableException,
  NotFoundException,
  ConflictException,
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Body,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Header,
  Req,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { QueryTypes } from 'sequelize';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { WebSocketLikeConstructor } from '@supabase/realtime-js';
import { IsString, MaxLength } from 'class-validator';
import { getRequiredEnv } from 'src/config/env.util';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { MultipartFileInterceptor } from '../../common/multipart-file.interceptor';
import { documentName, validateFile, MAX_SIZE } from './document.validation';
import {
  DocumentScope,
  DocumentScopeGuard,
  SHARED_SCOPE,
  SCOPE_SQL,
} from './document-scope';

const BUCKET = 'association-documents-private';
const READERS = [10001, 10000];
type DocumentRow = {
  id: string;
  name: string;
  path: string;
  mime: string;
  size: number;
  updatedAt: string;
};
class RenameDto {
  @IsString() @MaxLength(200) name: string;
}

@Injectable()
export class AssociationDocumentService {
  private client?: SupabaseClient;
  constructor(@InjectConnection() private readonly db: Sequelize) {}

  private async bucket() {
    this.client ??= createClient(
      getRequiredEnv('SUPABASE_URL'),
      getRequiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      {
        auth: { persistSession: false, autoRefreshToken: false },
        realtime: {
          transport: WebSocket as unknown as WebSocketLikeConstructor,
        },
      },
    );
    const { data, error } = await this.client.storage.getBucket(BUCKET);
    if (error || data?.public !== false)
      throw new ServiceUnavailableException('אחסון המסמכים אינו זמין');
    return this.client.storage.from(BUCKET);
  }
  async list(scope: DocumentScope = SHARED_SCOPE) {
    return this.db.query<DocumentRow>(
      `SELECT id, name, mime, size, updated_at AS "updatedAt" FROM public.association_documents WHERE ${SCOPE_SQL} ORDER BY updated_at DESC, id`,
      { replacements: { ...scope }, type: QueryTypes.SELECT },
    );
  }
  private async find(id: string, scope: DocumentScope) {
    const [row] = await this.db.query<DocumentRow>(
      `SELECT id, name, path, mime, size FROM public.association_documents WHERE id=:id AND ${SCOPE_SQL}`,
      { replacements: { id, ...scope }, type: QueryTypes.SELECT },
    );
    if (!row) throw new NotFoundException('המסמך אינו קיים');
    return row;
  }
  async upload(
    file?: Express.Multer.File,
    id?: string,
    scope: DocumentScope = SHARED_SCOPE,
  ) {
    const validated = await validateFile(file);
    const old = id ? await this.find(id, scope) : undefined;
    const path = `${randomUUID()}.${validated.extension}`;
    const bucket = await this.bucket();
    const { error } = await bucket.upload(path, file!.buffer, {
      contentType: validated.mime,
      upsert: false,
      cacheControl: '0',
    });
    if (error) throw new ServiceUnavailableException('העלאת הקובץ נכשלה');
    try {
      const rows = await this.db.query<DocumentRow>(
        old
          ? `UPDATE public.association_documents SET path=:path, mime=:mime, size=:size, updated_at=now() WHERE id=:id AND path=:oldPath AND ${SCOPE_SQL} RETURNING id`
          : 'INSERT INTO public.association_documents (name,path,mime,size,category,branch_id) VALUES (:name,:path,:mime,:size,:category,:branchId) RETURNING id',
        {
          replacements: {
            ...validated,
            ...scope,
            path,
            id: id ?? null,
            oldPath: old?.path ?? null,
          },
          type: QueryTypes.SELECT,
        },
      );
      if (!rows.length)
        throw new ConflictException('המסמך השתנה. יש לרענן ולנסות שוב');
    } catch (error) {
      await bucket.remove([path]);
      throw error;
    }
    // The committed row always points to an existing immutable object. Failed
    // cleanup leaves an inaccessible orphan rather than a broken document.
    if (old) await bucket.remove([old.path]);
    return { ok: true };
  }
  async rename(id: string, value: string, scope: DocumentScope = SHARED_SCOPE) {
    const name = documentName(value);
    const rows = await this.db.query(
      `UPDATE public.association_documents SET name=:name, updated_at=now() WHERE id=:id AND ${SCOPE_SQL} RETURNING id`,
      { replacements: { id, name, ...scope }, type: QueryTypes.SELECT },
    );
    if (!rows.length) throw new NotFoundException();
    return { ok: true };
  }
  async remove(id: string, scope: DocumentScope = SHARED_SCOPE) {
    const bucket = await this.bucket();
    await this.db.transaction(async (transaction) => {
      const rows = await this.db.query<DocumentRow>(
        `SELECT path FROM public.association_documents WHERE id=:id AND ${SCOPE_SQL} FOR UPDATE`,
        {
          replacements: { id, ...scope },
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      if (!rows.length) throw new NotFoundException();
      const { error } = await bucket.remove([rows[0].path]);
      if (error) throw new ServiceUnavailableException('מחיקת הקובץ נכשלה');
      await this.db.query(
        `DELETE FROM public.association_documents WHERE id=:id AND ${SCOPE_SQL}`,
        {
          replacements: { id, ...scope },
          type: QueryTypes.DELETE,
          transaction,
        },
      );
    });
    return { ok: true };
  }
  async view(
    id: string,
    download = false,
    scope: DocumentScope = SHARED_SCOPE,
  ) {
    const row = await this.find(id, scope);
    const bucket = await this.bucket();
    const { data, error } = await bucket.createSignedUrl(
      row.path,
      60,
      download ? { download: row.name } : undefined,
    );
    if (error || !data)
      throw new ServiceUnavailableException('פתיחת המסמך נכשלה');
    return { url: data.signedUrl, mime: row.mime, name: row.name };
  }
}

const uploadInterceptor = MultipartFileInterceptor('file', {
  limits: { fileSize: MAX_SIZE, files: 1, fields: 0, parts: 1 },
});
@Controller('association-documents')
@UseGuards(JwtAuthGuard, RolesGuard, DocumentScopeGuard)
@Roles(...READERS)
export class AssociationDocumentController {
  constructor(private readonly documents: AssociationDocumentService) {}
  @Get() @Header('Cache-Control', 'private, no-store') list(
    @Req() req: { documentScope: DocumentScope },
  ) {
    return this.documents.list(req.documentScope);
  }
  @Get(':id/view') @Header('Cache-Control', 'private, no-store') view(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { documentScope: DocumentScope },
  ) {
    return this.documents.view(id, false, req.documentScope);
  }
  @Get(':id/download') @Header('Cache-Control', 'private, no-store') download(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { documentScope: DocumentScope },
  ) {
    return this.documents.view(id, true, req.documentScope);
  }
  @Post()
  @UseInterceptors(uploadInterceptor)
  upload(
    @Req() req: { documentScope: DocumentScope },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.documents.upload(file, undefined, req.documentScope);
  }
  @Put(':id')
  @UseInterceptors(uploadInterceptor)
  replace(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { documentScope: DocumentScope },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.documents.upload(file, id, req.documentScope);
  }
  @Patch(':id')
  rename(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RenameDto,
    @Req() req: { documentScope: DocumentScope },
  ) {
    return this.documents.rename(id, body.name, req.documentScope);
  }
  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { documentScope: DocumentScope },
  ) {
    return this.documents.remove(id, req.documentScope);
  }
}
@Module({
  controllers: [AssociationDocumentController],
  providers: [AssociationDocumentService],
})
export class AssociationDocumentModule {}
