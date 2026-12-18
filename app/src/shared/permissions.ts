export type ModuleName = 'core' | 'payroll' | 'reimbursement' | 'automation' | 'portal' | 'archive'

export type PermissionId =
  | 'system.admin'
  | 'core.read'
  | 'core.write'
  | 'core.backup'
  | 'audit.read'
  | 'payroll.view'
  | 'payroll.edit'
  | 'payroll.submit'
  | 'payroll.export'
  | 'payroll.approve'
  | 'payroll.manage'
  | 'reimbursement.view'
  | 'reimbursement.edit'
  | 'reimbursement.submit'
  | 'reimbursement.export'
  | 'reimbursement.approve'
  | 'reimbursement.manage'
  | 'automation.execute'
  | 'automation.record'
  | 'portal.access'
  | 'archive.view'
  | 'archive.collect'
  | 'archive.view_original'
  | 'archive.review'
  | 'archive.export'

type WildcardPermission = '*'

export type RolePermissionMap = Record<string, readonly PermissionId[] | readonly [WildcardPermission]>

export const ALL_PERMISSION_IDS: readonly PermissionId[] = [
  'system.admin',
  'core.read',
  'core.write',
  'core.backup',
  'audit.read',
  'payroll.view',
  'payroll.edit',
  'payroll.submit',
  'payroll.export',
  'payroll.approve',
  'payroll.manage',
  'reimbursement.view',
  'reimbursement.edit',
  'reimbursement.submit',
  'reimbursement.export',
  'reimbursement.approve',
  'reimbursement.manage',
  'automation.execute',
  'automation.record',
  'portal.access',
  'archive.view',
  'archive.collect',
  'archive.view_original',
  'archive.review',
  'archive.export'
]

export const ROLE_PERMISSIONS: RolePermissionMap = {
  'system-admin': ['*'],
  'payroll-admin': [
    'core.read',
    'payroll.view',
    'payroll.edit',
    'payroll.submit',
    'payroll.export',
    'payroll.approve',
    'payroll.manage',
    'automation.execute',
    'automation.record',
    'portal.access',
    'audit.read',
    'archive.view',
    'archive.collect',
    'archive.view_original',
    'archive.review',
    'archive.export'
  ],
  'payroll-user': ['core.read', 'payroll.view', 'payroll.edit', 'payroll.submit', 'portal.access'],
  'payroll-viewer': ['core.read', 'payroll.view'],
  'reimbursement-admin': [
    'core.read',
    'reimbursement.view',
    'reimbursement.edit',
    'reimbursement.submit',
    'reimbursement.export',
    'reimbursement.approve',
    'reimbursement.manage',
    'automation.execute',
    'automation.record',
    'portal.access',
    'audit.read',
    'archive.view',
    'archive.collect',
    'archive.view_original',
    'archive.review',
    'archive.export'
  ],
  'reimbursement-user': [
    'core.read',
    'reimbursement.view',
    'reimbursement.edit',
    'reimbursement.submit',
    'portal.access'
  ],
  'reimbursement-viewer': ['core.read', 'reimbursement.view'],
  // 独立档案与人事角色：不自动赋予任何工资明细或报账权限。
  'archive-operator': ['core.read', 'archive.view', 'archive.collect', 'archive.view_original', 'archive.review'],
  'archive-viewer': ['core.read', 'archive.view'],
  'hr-operator': ['core.read', 'archive.view', 'archive.review']
}

export function splitRoleText(value: string | undefined): string[] {
  return String(value || '')
    .split(/[,\s;]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function permissionsForRoles(roles: readonly string[]): PermissionId[] {
  const granted = new Set<PermissionId>()
  for (const role of roles) {
    const permissions = ROLE_PERMISSIONS[role]
    if (!permissions) continue
    if (permissions[0] === '*') return [...ALL_PERMISSION_IDS]
    for (const permission of permissions as readonly PermissionId[]) {
      granted.add(permission)
    }
  }
  return [...granted]
}

export function roleHasPermission(roles: readonly string[], permission: PermissionId): boolean {
  return permissionsForRoles(roles).includes(permission)
}
