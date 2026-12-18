import {
  permissionsForRoles,
  roleHasPermission,
  splitRoleText,
  type ModuleName,
  type PermissionId
} from '../../../shared/permissions'
import { getCurrentAuthSession } from '../auth/authService'
import { app } from 'electron'

export type { ModuleName, PermissionId }

export function getCurrentRoleNames(): string[] {
  const configured = splitRoleText(process.env.GONGZI_LOCAL_ROLES || process.env.PAYROLL_LOCAL_ROLES)
  if (!app.isPackaged && process.env.NODE_ENV === 'development' && configured.length) return configured
  const session = getCurrentAuthSession()
  return session.authenticated ? session.roles : []
}

export function getCurrentPermissions(): PermissionId[] {
  return permissionsForRoles(getCurrentRoleNames())
}

export function hasPermission(permission: PermissionId): boolean {
  return roleHasPermission(getCurrentRoleNames(), permission)
}

export function assertPermission(permission: PermissionId): void {
  if (hasPermission(permission)) return
  throw new Error(`当前用户缺少权限：${permission}`)
}
