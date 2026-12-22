!macro preInit
  SetRegView 64
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz2\gongzibaozhang2"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz2\gongzibaozhang2"
  SetRegView 32
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz2\gongzibaozhang2"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz2\gongzibaozhang2"
!macroend

!macro customInit
  CreateDirectory "D:\laojiu"
  CreateDirectory "D:\laojiu\gzbz2"

  ; 2.5.15 及以前实例2 误装在业务根 D:\laojiu\gzbz2 本身，程序文件与数据目录混在一层。
  ; 升级时 NSIS 会从注册表带出旧的 $INSTDIR，这里必须把它重定向到子目录，
  ; 否则又装回根下，白名单漏项时会连数据一起删。
  ${If} $INSTDIR == ""
    StrCpy $INSTDIR "D:\laojiu\gzbz2\gongzibaozhang2"
  ${ElseIf} $INSTDIR == "D:\laojiu\gzbz2"
    StrCpy $INSTDIR "D:\laojiu\gzbz2\gongzibaozhang2"
  ${ElseIf} $INSTDIR == "D:\laojiu\gzbz2\desktop"
    StrCpy $INSTDIR "D:\laojiu\gzbz2\gongzibaozhang2"
  ${ElseIf} $INSTDIR == "D:\laojiu\gzbz2\gongzibaozhang2"
    StrCpy $INSTDIR "D:\laojiu\gzbz2\gongzibaozhang2"
  ${EndIf}
!macroend

!macro customInstall
  Delete "$DESKTOP\老九工资报账系统2 (*).lnk"
  Delete "$DESKTOP\老九工资报账系统2-内网执行端 (*).lnk"
  Delete "$DESKTOP\数据导入2 (*).lnk"
  Delete "$DESKTOP\工资数据2.lnk"
  Delete "$DESKTOP\工资数据2 (*).lnk"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\工资数据"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\temp"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\userData"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\backups"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\交换包\inbox"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\交换包\imported"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\交换包\failed"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\交换包\quarantine"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\交换包\outbox"
  CreateDirectory "D:\laojiu\gzbz2\gzbzdata\交换包\temp"
  CreateDirectory "D:\laojiu\gzbz2\数据导入2"
  CreateDirectory "D:\laojiu\gzbz2\数据导入2\已导入"
  CreateDirectory "D:\laojiu\gzbz2\数据导入2\导入失败"
  CreateShortcut "$DESKTOP\数据导入2.lnk" "D:\laojiu\gzbz2\数据导入2"
!macroend

!macro customRemoveFiles
  ; 卸载或升级时只删除程序文件，保留数据目录、导入目录和两个输出根。
  ;
  ; 实例2 现已统一装在 D:\laojiu\gzbz2\gongzibaozhang2 子目录；但升级自 <=2.5.15 旧版时
  ; 旧卸载器的 $INSTDIR 可能指向业务根 D:\laojiu\gzbz2 本身，程序文件与数据目录同级，因此这份白名单仍是保护防线。
  ; 漏一个就会被下面的 RMDir /r 整个递归删掉——工资数据2（月结归档）和
  ; 数据输出2 是输出目录改造后新增的顶层根，务必跟着一起加，别再漏。
  FindFirst $R0 $R1 "$INSTDIR\*.*"
  remove_loop:
    StrCmp $R1 "" remove_done
    StrCmp $R1 "." remove_next
    StrCmp $R1 ".." remove_next
    StrCmp $R1 "gzbz" remove_next
    StrCmp $R1 "gzbzdata" remove_next
    StrCmp $R1 "数据导入" remove_next
    StrCmp $R1 "数据导入2" remove_next
    StrCmp $R1 "工资数据" remove_next
    StrCmp $R1 "工资数据2" remove_next
    StrCmp $R1 "数据输出" remove_next
    StrCmp $R1 "数据输出2" remove_next
    StrCmp $R1 "工资档案原件" remove_next
    StrCmp $R1 "工资档案原件2" remove_next
    StrCmp $R1 "工资档案图片2" remove_next
    StrCmp $R1 "工资档案待导入" remove_next
    StrCmp $R1 "工资档案待导入2" remove_next
    ; 保留手动放置的一体化登录辅助工具目录，避免覆盖升级时被删除。
    StrCmp $R1 "native" remove_next

    IfFileExists "$INSTDIR\$R1\*.*" remove_dir remove_file
    remove_dir:
      RMDir /r "$INSTDIR\$R1"
      Goto remove_next
    remove_file:
      Delete "$INSTDIR\$R1"

    remove_next:
      FindNext $R0 $R1
      Goto remove_loop

  remove_done:
    FindClose $R0
    RMDir "$INSTDIR"
!macroend
