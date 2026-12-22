!macro preInit
  SetRegView 64
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz\gongzibaozhang"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz\gongzibaozhang"
  SetRegView 32
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz\gongzibaozhang"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\laojiu\gzbz\gongzibaozhang"
!macroend

!macro customInit
  CreateDirectory "D:\laojiu"
  CreateDirectory "D:\laojiu\gzbz"

  ${If} $INSTDIR == ""
    StrCpy $INSTDIR "D:\laojiu\gzbz\gongzibaozhang"
  ${ElseIf} $INSTDIR == "D:\laojiu\gzbz\gongzibaozhang\desktop"
    StrCpy $INSTDIR "D:\laojiu\gzbz\gongzibaozhang"
  ${ElseIf} $INSTDIR == "D:\laojiu\gzbz\gongzibaozhang"
    StrCpy $INSTDIR "D:\laojiu\gzbz\gongzibaozhang"
  ${EndIf}
!macroend

!macro customInstall
  Delete "$DESKTOP\老九工资报账系统 (*).lnk"
  Delete "$DESKTOP\老九工资报账系统-内网执行端 (*).lnk"
  Delete "$DESKTOP\数据导入 (*).lnk"
  Delete "$DESKTOP\工资数据.lnk"
  Delete "$DESKTOP\工资数据 (*).lnk"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\工资数据"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\temp"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\userData"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\backups"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\交换包\inbox"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\交换包\imported"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\交换包\failed"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\交换包\quarantine"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\交换包\outbox"
  CreateDirectory "D:\laojiu\gzbz\gzbzdata\交换包\temp"
  CreateDirectory "D:\laojiu\gzbz\数据导入"
  CreateDirectory "D:\laojiu\gzbz\数据导入\已导入"
  CreateDirectory "D:\laojiu\gzbz\数据导入\导入失败"
  CreateShortcut "$DESKTOP\数据导入.lnk" "D:\laojiu\gzbz\数据导入"
!macroend

!macro customRemoveFiles
  ; 卸载或升级时只删除程序文件，保留数据目录和数据导入目录。
  FindFirst $R0 $R1 "$INSTDIR\*.*"
  remove_loop:
    StrCmp $R1 "" remove_done
    StrCmp $R1 "." remove_next
    StrCmp $R1 ".." remove_next
    StrCmp $R1 "实例2" remove_next
    StrCmp $R1 "gzbz" remove_next
    StrCmp $R1 "gzbzdata" remove_next
    StrCmp $R1 "数据导入" remove_next
    ; 实例1 装在 gongzibaozhang 子目录，数据目录在上一级、本来就扫不到；
    ; 这几条是防御性的，万一将来改成装在 D:\laojiu\gzbz 根下也不会删数据。
    StrCmp $R1 "工资数据" remove_next
    StrCmp $R1 "数据输出" remove_next
    StrCmp $R1 "工资档案原件" remove_next
    StrCmp $R1 "工资档案图片" remove_next
    StrCmp $R1 "工资档案待导入" remove_next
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
