export type PayrollInstanceId = 'main' | 'copy2'

export type PayrollInstanceSummary = {
  id: PayrollInstanceId
  displayName: string
  isSecondary: boolean
  /** 业务根，四个业务目录的父目录（`D:\laojiu\gzbz` / `…\gzbz2`）。 */
  businessRoot: string
  dataRoot: string
  installRoot: string
  businessImportRoot: string
  importFolder: string
  /** 顶层「工资数据」：只放每月工资报账月结归档（保留 YYYY-MM 结构）。 */
  salaryOutputRoot: string
  /** 顶层「数据输出」：除工资报账外的一切输出，平铺不建子目录。 */
  dataOutputRoot: string
  /** 顶层「工资档案原件」：按学校与哈希受控存储，避开常规工资备份与清理目录。 */
  archiveOriginalsRoot: string
  /** 扫描/拍照原图自动监听入口：已与「数据导入」合并共用同一目录（Excel 与 JPG/PNG 按扩展名自动分流）。 */
  archiveImportFolder: string
  /** 旧独立监听目录「工资档案待导入」：仅用于启动时迁移残留待识图片并清理空目录，不再新建。 */
  legacyArchiveImportFolder: string
  /** 旧输出位置 gzbzdata\工资数据：只读回退，不再写入。 */
  legacySalaryOutputRoot: string
  tempRoot: string
  userDataRoot: string | null
  portalPartitionPrefix: string
  shortcutSuffix: string
}

type ResolveInput = {
  env?: Record<string, string | undefined>
  argv?: string[]
  execPath?: string
  appName?: string
}

type BuildInput = {
  id: PayrollInstanceId
  isDevelopment: boolean
  env?: Record<string, string | undefined>
  /**
   * 业务根覆盖：只有 config/paths 的盘符兜底探测会传。
   * 传入时路径形态不变（仍是 <根>\laojiu\gzbz[2] 那一套子目录），只换最前面的盘符/家目录。
   */
}

const mainRoot = 'D:\\laojiu\\gzbz'
const copy2Root = 'D:\\laojiu\\gzbz2'
const dataRootName = 'gzbzdata'
const installRootName = 'gongzibaozhang'
const copy2InstallRootName = 'gongzibaozhang2'
const businessImportRootName = '数据导入'
const copy2BusinessImportRootName = '数据导入2'
const salaryOutputRootName = '工资数据'
const copy2SalaryOutputRootName = '工资数据2'
const dataOutputRootName = '数据输出'
const copy2DataOutputRootName = '数据输出2'
const archiveOriginalsRootName = '工资档案原件'
const copy2ArchiveOriginalsRootName = '工资档案原件2'
const archiveImportFolderName = '工资档案待导入'
const copy2ArchiveImportFolderName = '工资档案待导入2'

export function resolvePayrollInstanceId(input: ResolveInput = {}): PayrollInstanceId {
  const execPath = String(input.execPath || '').toLowerCase()
  const appName = String(input.appName || '').toLowerCase()
  if (
    execPath.includes('\\gongzibaozhang2\\') ||
    execPath.includes('/gongzibaozhang2/') ||
    execPath.includes('\\gongzibaozhang\\实例2\\') ||
    execPath.includes('/gongzibaozhang/实例2/') ||
    execPath.includes('\\gzbz2\\') ||
    execPath.includes('/gzbz2/') ||
    execPath.includes('\\gzxt2\\') ||
    execPath.includes('/gzxt2/') ||
    execPath.includes('工资报账系统2') ||
    execPath.includes('工资系统2') ||
    appName.includes('工资报账系统2') ||
    appName.includes('工资系统2')
  ) {
    return 'copy2'
  }
  return 'main'
}

export function buildPayrollInstanceSummary(input: BuildInput): PayrollInstanceSummary {
  const isCopy2 = input.id === 'copy2'
  const businessRoot = isCopy2 ? copy2Root : mainRoot
  const dataRoot = joinWin(businessRoot, dataRootName)
  // 两个实例的目录结构完全对称，只差一个「2」：程序都装在业务根下的子目录，
  // 数据目录（gzbzdata / 数据导入 / 工资数据 / 数据输出）与它同级。
  // 实例2 早期误装在业务根本身，导致程序文件和数据目录混在一层——
  // 卸载脚本的"只删程序、保留数据"白名单一旦漏项就会连数据一起递归删掉，
  // 已经因此漏掉过工资数据2/数据输出2。改回子目录后，数据目录在上一级、根本扫不到。
  const installRoot = joinWin(businessRoot, isCopy2 ? copy2InstallRootName : installRootName)
  const businessImportRoot = joinWin(
    businessRoot,
    isCopy2 ? copy2BusinessImportRootName : businessImportRootName
  )
  const importFolder = businessImportRoot
  const salaryOutputRoot = joinWin(
    businessRoot,
    isCopy2 ? copy2SalaryOutputRootName : salaryOutputRootName
  )
  const dataOutputRoot = joinWin(
    businessRoot,
    isCopy2 ? copy2DataOutputRootName : dataOutputRootName
  )
  const archiveOriginalsRoot = joinWin(
    businessRoot,
    isCopy2 ? copy2ArchiveOriginalsRootName : archiveOriginalsRootName
  )
  const archiveImportFolder = businessImportRoot
  const legacyArchiveImportFolder = joinWin(
    businessRoot,
    isCopy2 ? copy2ArchiveImportFolderName : archiveImportFolderName
  )
  // 旧输出位置：gzbzdata\工资数据。改造前的历史文件留在这里，只读回退，不再写入。
  const legacySalaryOutputRoot = joinWin(dataRoot, '工资数据')
  const tempRoot = joinWin(dataRoot, 'temp')
  const userDataRoot = joinWin(dataRoot, 'userData')

  return {
    id: input.id,
    displayName: isCopy2 ? '老九工资报账系统2' : '老九工资报账系统',
    isSecondary: isCopy2,
    businessRoot,
    dataRoot,
    installRoot,
    businessImportRoot,
    importFolder,
    salaryOutputRoot,
    dataOutputRoot,
    archiveOriginalsRoot,
    archiveImportFolder,
    legacyArchiveImportFolder,
    legacySalaryOutputRoot,
    tempRoot,
    userDataRoot,
    portalPartitionPrefix: isCopy2 ? 'integrated-portal2' : 'integrated-portal',
    shortcutSuffix: isCopy2 ? '2' : ''
  }
}

function joinWin(...segments: string[]): string {
  return segments
    .map((segment, index) =>
      index === 0
        ? segment.replace(/[\\/]+$/, '')
        : segment.replace(/^[\\/]+|[\\/]+$/g, '')
    )
    .filter(Boolean)
    .join('\\')
}
