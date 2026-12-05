import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AuthorizationService, AuthUser } from '../auth/authorization.service';

export type DocumentScope = { category: string; branchId: string | null };
export const SHARED_SCOPE: DocumentScope = {
  category: 'forms-and-procedures',
  branchId: null,
};
export const SCOPE_SQL =
  'category=:category AND branch_id IS NOT DISTINCT FROM :branchId';
export function documentScope(
  user: AuthUser,
  category: unknown,
  branch: unknown,
  write: boolean,
): DocumentScope {
  const authorization = new AuthorizationService();
  const value = category ?? SHARED_SCOPE.category;
  if (
    ![
      'forms-and-procedures',
      'annual-activity-rates',
      'price-quotes',
      'publication-materials',
    ].includes(value as string)
  )
    throw new BadRequestException('קטגוריית מסמכים אינה תקינה');
  const shared = ['forms-and-procedures', 'annual-activity-rates'].includes(
    value as string,
  );
  if (shared) {
    if (branch !== undefined)
      throw new BadRequestException('לקטגוריה משותפת אין סניף');
    authorization.resolveAdminBranchScope(user);
    if (write) authorization.assertSuperAdmin(user);
    return { category: value as string, branchId: null };
  }
  if (typeof branch !== 'string' || !branch.trim())
    throw new BadRequestException('יש לבחור סניף');
  if (!authorization.hasAdminAccess(user, branch))
    throw new ForbiddenException('אין הרשאה לסניף');
  return { category: value as string, branchId: branch };
}
@Injectable()
export class DocumentScopeGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.documentScope = documentScope(
      req.user,
      req.query.category,
      req.query.branchId,
      !['GET', 'HEAD'].includes(req.method),
    );
    return true;
  }
}
