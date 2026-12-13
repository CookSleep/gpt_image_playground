; 基于 tauri-cli 2.12.1 内置的 NSIS 模板，由 tauri.conf.json 的 bundle.windows.nsis.template 引用。
; 改动处均以“GPT Image Playground：”注释标出，升级 Tauri CLI 时需对照新版内置模板同步。
Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName
; GPT Image Playground：“添加到 PATH”的选择（1 添加，0 不添加）及安装目录页上的复选框
Var AddToPath
Var AddToPathCheckbox

; GPT Image Playground：结束正在运行的命令行程序，不询问。它只是等待主程序回复，主程序已由 CheckIfAppIsRunning 询问后结束，
; 这时还在运行的只有正在启动或读取输入的进程
!macro KillCliProcesses
  !insertmacro RestartManager_ShutdownFile "$INSTDIR\bin\gpt-image-playground.exe" $0
  ${IfThen} $0 <> 0 ${|} DetailPrint "$(killCliFailed)" ${|}
!macroend

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages, must be ordered as they appear
; 1. Welcome Page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall
Function PageReinstall
  ; Uninstall previous WiX installation if exists.
  ;
  ; A WiX installer stores the installation info in registry
  ; using a UUID and so we have to loop through all keys under
  ; `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`
  ; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
  ;
  ; This has a potential issue that there maybe another installation that matches
  ; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
  ; however, this should be fine since the user will have to confirm the uninstallation
  ; and they can chose to abort it if doesn't make sense.
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $WixMode 1
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    Goto compare_version
  wix_loop_done:

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$R0$R1" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0
  ; Reinstalling the same version
  ${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ; Downgrading
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ${Else}
    Abort
  ${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the beginning
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $R4
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 24u $R1
    Pop $R1

    ${NSD_CreateRadioButton} 30u 50u -30u 8u $R2
    Pop $R2
    ${NSD_OnClick} $R2 PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 8u $R3
    Pop $R3
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
    !endif
    ${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    ${If} $ReinstallPageCheck <> 2
      SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $R3 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $R2
    nsDialogs::Show
  ${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  ${NSD_GetState} $R2 $R1
  ${If} $R1 == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd
Function PageLeaveReinstall
  ${NSD_GetState} $R2 $R1

  ; If migrating from Wix, always uninstall
  ${If} $WixMode = 1
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; $R0 holds whether same(0)/upgrading(1)/downgrading(-1) version
  ; $R1 holds the radio buttons state:
  ;   1 => first choice was selected
  ;   0 => second choice was selected
  ${If} $R0 = 0 ; Same version, proceed
    ${If} $R1 = 1              ; User chose to add/reinstall
      Goto reinst_done
    ${Else}                    ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $R0 = 1 ; Upgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${ElseIf} $R0 = -1 ; Downgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    HideWindow
    ClearErrors

    ${If} $WixMode = 1
      ReadRegStr $R1 HKLM "$R6" "UninstallString"
      ExecWait '$R1' $0
    ${Else}
      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $R1 "$R1 /P" ${|} ; append /P
      StrCpy $R1 "$R1 _?=$4" ; append uninstall directory
      ExecWait '$R1' $0
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $0 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $0 <> 0
    ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixMode = 1
      ${AndIf} $0 = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $0 = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}
  reinst_done:
FunctionEnd

; 5. Choose install directory page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
; GPT Image Playground：所选目录下已有不属于本应用的 data 文件夹（非空，且没有 data.db、download-dir.txt 和 webview）时阻止继续。
; 应用数据固定在 <安装目录>\data，误用用户自己的 data 文件夹会混入应用数据，卸载勾选删除数据时也会把它删掉。
; 本页另加“添加到 PATH”复选框
!define MUI_PAGE_CUSTOMFUNCTION_SHOW InstallDirPageShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstallDirPageLeave
!insertmacro MUI_PAGE_DIRECTORY
Function InstallDirPageShow
  ; 放在“目标文件夹”分组框（1020）正上方，说明文字下面的空白处；位置按分组框和窗口 DPI 计算
  FindWindow $1 "#32770" "" $HWNDPARENT
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  GetDlgItem $3 $1 1020
  System::Call "*(i,i,i,i) p .r4"
  System::Call "user32::GetWindowRect(p r3, p r4)"
  System::Call "user32::MapWindowPoints(p 0, p r1, p r4, i 2)"
  System::Call "*$4(i, i .r5, i .r6, i)"
  System::Free $4
  IntOp $7 25 * $2
  IntOp $7 $7 / 96
  IntOp $8 6 * $2
  IntOp $8 $8 / 96
  IntOp $5 $5 - $7
  IntOp $5 $5 - $8
  ; 说明文字（1006）的区域原本一直延伸到分组框，收短到复选框上方，避免重叠时互相覆盖
  GetDlgItem $0 $1 1006
  System::Call "user32::SetWindowPos(p r0, p 0, i 0, i 0, i r6, i r5, i 0x16)"
  StrCpy $0 "$(addToPathCheckbox)"
  System::Call 'user32::CreateWindowEx(i ${__NSD_CheckBox_EXSTYLE}, w "${__NSD_CheckBox_CLASS}", w r0, i ${__NSD_CheckBox_STYLE}, i 0, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $AddToPathCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $0
  SendMessage $AddToPathCheckbox ${WM_SETFONT} $0 1
  ${If} $AddToPath = 1
    SendMessage $AddToPathCheckbox ${BM_SETCHECK} ${BST_CHECKED} 0
  ${EndIf}
FunctionEnd
Function InstallDirPageLeave
  SendMessage $AddToPathCheckbox ${BM_GETCHECK} 0 0 $AddToPath
  ${If} ${FileExists} "$INSTDIR\data\data.db"
  ${OrIf} ${FileExists} "$INSTDIR\data\download-dir.txt"
  ${OrIf} ${FileExists} "$INSTDIR\data\webview\*.*"
    Return
  ${EndIf}
  ; *.* 也匹配 . 和 ..，跳过它们才能判断是否为空
  ClearErrors
  FindFirst $0 $1 "$INSTDIR\data\*.*"
  ${DoUntil} ${Errors}
    ${If} $1 != "."
    ${AndIf} $1 != ".."
      FindClose $0
      MessageBox MB_ICONEXCLAMATION "$(foreignDataDirExists)"
      Abort
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
FunctionEnd

; GPT Image Playground：把 <安装目录>\bin 加入当前用户的 PATH（$AddToPath 为 1），或移除之前加入的条目（为 0）。
; 只改 HKCU\Environment 的 Path，保持原有类型（通常为 REG_EXPAND_SZ，不展开其中的 %变量%），
; 其他条目原样保留；条目与该目录逐条比较（不区分大小写），已有时不重复添加。
; NSIS 字符串最长 ${NSIS_MAX_STRLEN} 个字符，Path 再长读出来会被截断，这时不修改，避免写回残缺的 Path
!macro UpdateUserPathFunction un
Function ${un}UpdateUserPath
  ; $R0 类型，$R1 字节数（含结尾的 NUL）；RRF_RT_ANY | RRF_NOEXPAND
  System::Call 'advapi32::RegGetValueW(p 0x80000001, w "Environment", w "Path", i 0x1000ffff, *i .R0, p 0, *i .R1) i .R2'
  StrCpy $R3 ""
  ${If} $R2 = 2
    ; 没有 Path 时新建，类型与系统默认一致
    StrCpy $R0 2
  ${ElseIf} $R2 <> 0
    DetailPrint "$(pathReadFailed)"
    Return
  ${ElseIf} $R0 <> 1
  ${AndIf} $R0 <> 2
    DetailPrint "$(pathInvalidType)"
    Return
  ${Else}
    StrLen $R4 "$INSTDIR\bin"
    IntOp $R5 $R1 / 2
    IntOp $R5 $R5 + $R4
    IntOp $R5 $R5 + 2
    ${If} $R5 > ${NSIS_MAX_STRLEN}
      DetailPrint "$(pathTooLong)"
      Return
    ${EndIf}
    ReadRegStr $R3 HKCU "Environment" "Path"
  ${EndIf}

  ; $R4 去掉该目录后的 Path，$R5 是否找到，$R6 未处理的部分，$R9 $R4 中是否已有条目
  StrCpy $R4 ""
  StrCpy $R5 0
  StrCpy $R6 $R3
  StrCpy $R9 0
  ${Do}
    StrCpy $R7 0
    ${Do}
      StrCpy $R8 $R6 1 $R7
      ${If} $R8 == ""
      ${OrIf} $R8 == ";"
        ${ExitDo}
      ${EndIf}
      IntOp $R7 $R7 + 1
    ${Loop}
    StrCpy $0 $R6 $R7
    IntOp $R7 $R7 + 1
    StrCpy $R6 $R6 "" $R7
    ${If} $0 == "$INSTDIR\bin"
    ${OrIf} $0 == "$INSTDIR\bin\"
      StrCpy $R5 1
    ${ElseIf} $R9 = 1
      StrCpy $R4 "$R4;$0"
    ${Else}
      StrCpy $R4 $0
      StrCpy $R9 1
    ${EndIf}
  ${LoopUntil} $R8 == ""

  ${If} $AddToPath = 1
    ${IfThen} $R5 = 1 ${|} Return ${|}
    ; 原 Path 以分号结尾时新条目后也加分号，移除时才能恢复成原样
    StrCpy $R8 $R3 1 -1
    ${If} $R3 == ""
      StrCpy $R4 "$INSTDIR\bin"
    ${ElseIf} $R8 == ";"
      StrCpy $R4 "$R3$INSTDIR\bin;"
    ${Else}
      StrCpy $R4 "$R3;$INSTDIR\bin"
    ${EndIf}
  ${Else}
    ${IfThen} $R5 = 0 ${|} Return ${|}
  ${EndIf}

  ${If} $R4 == ""
    DeleteRegValue HKCU "Environment" "Path"
  ${ElseIf} $R0 = 1
    WriteRegStr HKCU "Environment" "Path" $R4
  ${Else}
    WriteRegExpandStr HKCU "Environment" "Path" $R4
  ${EndIf}
  ; 通知资源管理器等重新读取环境变量；SMTO_ABORTIFHUNG 跳过无响应的窗口
  System::Call 'user32::SendMessageTimeoutW(p ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, p 0, w "Environment", i 0x2, i 5000, *p .s)'
  Pop $R9
FunctionEnd
!macroend
!insertmacro UpdateUserPathFunction ""
!insertmacro UpdateUserPathFunction "un."

; GPT Image Playground：默认保存地址页。
; 客户端“文件保存位置”为“默认地址”时使用该目录，安装时写入 <安装目录>\data\download-dir.txt。
; 被动（/P，应用内更新使用）、更新（/UPDATE）和静默安装不显示；安装目录中已有数据或该文件、
; 或数据目录已在客户端中改到别处（存在 data-dir）时也不显示，不写入，保留用户之前的选择
Var DownloadDir
Var DownloadDirDefault
Var DownloadDirInput
Page custom DownloadDirPageShow DownloadDirPageLeave
Function DownloadDirPageShow
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
  ${OrIf} ${FileExists} "$INSTDIR\data\download-dir.txt"
  ${OrIf} ${FileExists} "$INSTDIR\data\data.db"
  ${OrIf} ${FileExists} "$INSTDIR\data-dir"
    StrCpy $DownloadDir ""
    Abort
  ${EndIf}
  ; 返回上一步更换安装目录后，未改动过的默认值跟随新的安装目录
  ${If} $DownloadDir == ""
  ${OrIf} $DownloadDir == $DownloadDirDefault
    StrCpy $DownloadDir "$INSTDIR\downloads"
  ${EndIf}
  StrCpy $DownloadDirDefault "$INSTDIR\downloads"

  !insertmacro MUI_HEADER_TEXT "$(downloadDirTitle)" "$(downloadDirSubtitle)"
  nsDialogs::Create 1018
  Pop $0
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}
  ${NSD_CreateLabel} 0 0 100% 42u "$(downloadDirDescription)"
  Pop $0
  ${NSD_CreateDirRequest} 0 50u -62u 13u $DownloadDir
  Pop $DownloadDirInput
  ${NSD_CreateBrowseButton} -57u 49u 57u 15u "$(downloadDirBrowse)"
  Pop $0
  ${NSD_OnClick} $0 DownloadDirPageBrowse
  nsDialogs::Show
FunctionEnd
Function DownloadDirPageBrowse
  ${NSD_GetText} $DownloadDirInput $0
  nsDialogs::SelectFolderDialog "$(downloadDirTitle)" $0
  Pop $0
  ${If} $0 != error
    ${NSD_SetText} $DownloadDirInput $0
  ${EndIf}
FunctionEnd
Function DownloadDirPageLeave
  ${NSD_GetText} $DownloadDirInput $0
  ; 只接受带盘符或 UNC 的绝对路径，相对路径会被客户端忽略
  StrCpy $1 $0 1 1
  StrCpy $2 $0 1 2
  StrCpy $3 $0 2
  ${IfThen} $2 == "/" ${|} StrCpy $2 "\" ${|}
  ${If} "$1$2" != ":\"
  ${AndIf} $3 != "\\"
    MessageBox MB_ICONEXCLAMATION "$(downloadDirNeedFullPath)"
    Abort
  ${EndIf}
  ; 规范化 /、. 和 ..，并去掉末尾的反斜杠后再比较
  System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r1, p 0) i .r2'
  ${If} $2 = 0
    MessageBox MB_ICONEXCLAMATION "$(downloadDirInvalidPath)"
    Abort
  ${EndIf}
  StrCpy $3 $1 1 -1
  StrLen $4 $1
  ${If} $3 == "\"
  ${AndIf} $4 > 3
    IntOp $4 $4 - 1
    StrCpy $1 $1 $4
  ${EndIf}
  ${If} ${FileExists} $1
  ${AndIfNot} ${FileExists} "$1\*.*"
    MessageBox MB_ICONEXCLAMATION "$(downloadDirIsFile)"
    Abort
  ${EndIf}
  ; 不能落在应用数据目录及其子目录中（客户端同样会忽略），比较不区分大小写
  StrCpy $5 "$INSTDIR\data"
  System::Call 'kernel32::GetFullPathNameW(w r5, i ${NSIS_MAX_STRLEN}, w .r5, p 0)'
  StrLen $4 $5
  StrCpy $6 $1 $4
  StrCpy $7 $1 1 $4
  ${If} $6 == $5
    ${If} $7 == ""
    ${OrIf} $7 == "\"
      MessageBox MB_ICONEXCLAMATION "$(downloadDirInDataDir)"
      Abort
    ${EndIf}
  ${EndIf}
  StrCpy $DownloadDir $1
FunctionEnd

; 6. Start menu shortcut page
Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

; 7. Installation page
!insertmacro MUI_PAGE_INSTFILES

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
!define MUI_FINISHPAGE_NOAUTOCLOSE
; Use show readme button in the finish page as a button create a desktop shortcut
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
; Show run app after installation.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a `Delete app data` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  StrCpy $0 "$(deleteAppDataCheckbox)"
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w r0, i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

; GPT Image Playground：自定义界面与日志文案的双语定义（需位于 MUI_LANGUAGE 之后）
!ifdef LANG_ENGLISH
  LangString killCliFailed ${LANG_ENGLISH} "Failed to stop ${PRODUCTNAME} CLI (error code $0)."
  LangString addToPathCheckbox ${LANG_ENGLISH} "Add to PATH (run gpt-image-playground directly from the command line)"
  LangString foreignDataDirExists ${LANG_ENGLISH} "The selected folder already contains a data folder that does not belong to ${PRODUCTNAME}. Please choose another folder."
  LangString pathReadFailed ${LANG_ENGLISH} "Failed to read PATH (error code $R2); left unchanged."
  LangString pathInvalidType ${LANG_ENGLISH} "PATH is not a string value; left unchanged."
  LangString pathTooLong ${LANG_ENGLISH} "PATH is too long; left unchanged."
  LangString downloadDirTitle ${LANG_ENGLISH} "Choose Default Save Location"
  LangString downloadDirSubtitle ${LANG_ENGLISH} "Choose the default folder for saved images and backups."
  LangString downloadDirDescription ${LANG_ENGLISH} "When “File save location” is set to “Default location”, downloaded images and exported backups are saved directly to this folder. You can change it later in Settings.$\r$\n$\r$\nThis folder will not be deleted when uninstalling."
  LangString downloadDirBrowse ${LANG_ENGLISH} "B&rowse..."
  LangString downloadDirNeedFullPath ${LANG_ENGLISH} "Please enter a full folder path, such as D:\Pictures."
  LangString downloadDirInvalidPath ${LANG_ENGLISH} "Invalid folder path. Please choose another folder."
  LangString downloadDirIsFile ${LANG_ENGLISH} "The selected path is a file. Please choose a folder."
  LangString downloadDirInDataDir ${LANG_ENGLISH} "Cannot choose ${PRODUCTNAME}'s data folder or a subfolder inside it. Please choose another folder."
  LangString deleteAppDataCheckbox ${LANG_ENGLISH} "Delete app data (saved images and backups will be kept)"
  LangString downloadDirWriteFailed ${LANG_ENGLISH} "Failed to write default save location: $INSTDIR\data\download-dir.txt"
  LangString uninstallSkipForeignDataDir ${LANG_ENGLISH} "Data folder $3 does not contain ${PRODUCTNAME} data (data.db and webview); skipped."
!endif
!ifdef LANG_SIMPCHINESE
  LangString killCliFailed ${LANG_SIMPCHINESE} "无法结束 ${PRODUCTNAME} CLI（错误码 $0）。"
  LangString addToPathCheckbox ${LANG_SIMPCHINESE} "添加到 PATH（可在命令行中直接运行 gpt-image-playground）"
  LangString foreignDataDirExists ${LANG_SIMPCHINESE} "所选文件夹中已有一个不属于 ${PRODUCTNAME} 的 data 文件夹，请改选其他文件夹。"
  LangString pathReadFailed ${LANG_SIMPCHINESE} "无法读取 PATH（错误码 $R2），未修改。"
  LangString pathInvalidType ${LANG_SIMPCHINESE} "PATH 不是字符串类型，未修改。"
  LangString pathTooLong ${LANG_SIMPCHINESE} "PATH 过长，未修改。"
  LangString downloadDirTitle ${LANG_SIMPCHINESE} "选择默认保存地址"
  LangString downloadDirSubtitle ${LANG_SIMPCHINESE} "选择图片和备份默认保存到的文件夹。"
  LangString downloadDirDescription ${LANG_SIMPCHINESE} "客户端的“文件保存位置”为“默认地址”时，下载的图片和导出的备份会直接保存到下面的文件夹。安装后也可以在客户端的设置中修改。$\r$\n$\r$\n卸载时不会删除该文件夹。"
  LangString downloadDirBrowse ${LANG_SIMPCHINESE} "浏览(&R)..."
  LangString downloadDirNeedFullPath ${LANG_SIMPCHINESE} "请填写完整的文件夹路径，例如 D:\Pictures。"
  LangString downloadDirInvalidPath ${LANG_SIMPCHINESE} "文件夹路径无效，请重新选择。"
  LangString downloadDirIsFile ${LANG_SIMPCHINESE} "所选路径是一个文件，请选择文件夹。"
  LangString downloadDirInDataDir ${LANG_SIMPCHINESE} "不能选择 ${PRODUCTNAME} 的 data 文件夹或其中的文件夹，请改选其他文件夹。"
  LangString deleteAppDataCheckbox ${LANG_SIMPCHINESE} "删除应用数据（不会删除已保存的图片和备份）"
  LangString downloadDirWriteFailed ${LANG_SIMPCHINESE} "无法写入默认保存地址：$INSTDIR\data\download-dir.txt"
  LangString uninstallSkipForeignDataDir ${LANG_SIMPCHINESE} "数据目录 $3 中没有本应用的数据（data.db 和 webview 文件夹），未删除。"
!endif

Function .onInit
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; GPT Image Playground：“添加到 PATH”默认勾选；已安装过时沿用上次的选择，应用内更新与静默覆盖安装都保持不变
  StrCpy $AddToPath 1
  ClearErrors
  ReadRegDWORD $0 SHCTX "${UNINSTKEY}" "AddToPath"
  ${IfNot} ${Errors}
    StrCpy $AddToPath $0
  ${EndIf}
FunctionEnd


Section EarlyChecks
  ; Abort silent installer if downgrades is disabled
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
    ; If downgrading
    ${If} $R0 = -1
      System::Call 'kernel32::AttachConsole(i -1)i.r0'
      ${If} $0 <> 0
        System::Call 'kernel32::GetStdHandle(i -11)i.r0'
        System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
        FileWrite $0 "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif

SectionEnd

Section WebView2
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
SectionEnd

Section Install
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !insertmacro KillCliProcesses

  ; Copy main executable
  File "${MAINBINARYSRCPATH}"

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  ; GPT Image Playground：上面装到安装目录的命令行程序 gpt-image-playground-cli.exe（Cargo.toml 中的 [[bin]]）
  ; 移到 bin\gpt-image-playground.exe：与主程序同名，所以单独放在 bin 中，加入 PATH 的也是 bin
  CreateDirectory "$INSTDIR\bin"
  Delete "$INSTDIR\bin\gpt-image-playground.exe"
  Rename "$INSTDIR\gpt-image-playground-cli.exe" "$INSTDIR\bin\gpt-image-playground.exe"

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; GPT Image Playground：不卸载直接装到别的目录时，先从 PATH 中移除旧安装目录的条目，再按本次的选择处理新目录
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "InstallLocation"
  StrCpy $2 $1 1
  ${If} $2 == '"'
    StrCpy $1 $1 -1 1
  ${EndIf}
  ${If} $1 != ""
  ${AndIf} $1 != $INSTDIR
    StrCpy $2 $INSTDIR
    StrCpy $3 $AddToPath
    StrCpy $INSTDIR $1
    StrCpy $AddToPath 0
    Call UpdateUserPath
    StrCpy $INSTDIR $2
    StrCpy $AddToPath $3
  ${EndIf}

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ; GPT Image Playground：按选择把 bin 加入 PATH，取消勾选时移除之前添加的条目；记下选择，以后更新时沿用
  Call UpdateUserPath
  WriteRegDWORD SHCTX "${UNINSTKEY}" "AddToPath" $AddToPath

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  ; GPT Image Playground：写入默认保存地址页选择的目录，一行绝对路径，UTF-8 无 BOM。
  ; NSIS 的 FileWrite 只能写系统 ANSI 编码，中文路径需先转为 UTF-8 再写入
  ${If} $DownloadDir != ""
    CreateDirectory "$INSTDIR\data"
    ClearErrors
    FileOpen $0 "$INSTDIR\data\download-dir.txt" w
    ${If} ${Errors}
      DetailPrint "$(downloadDirWriteFailed)"
    ${Else}
      StrCpy $4 $DownloadDir
      System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w r4, i -1, p 0, i 0, p 0, p 0) i .r1'
      System::Alloc $1
      Pop $2
      System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w r4, i -1, p r2, i r1, p 0, p 0)'
      ; 不写入结尾的 NUL
      IntOp $1 $1 - 1
      System::Call 'kernel32::WriteFile(p r0, p r2, i r1, *i .r3, p 0)'
      System::Free $2
      FileClose $0
    ${EndIf}
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  ; GPT Image Playground：未启用语言选择弹窗时卸载直接跟随系统语言，避免注册表缺少记录时意外弹出语言选择框
  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_UNGETLANGUAGE
  !endif

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

; GPT Image Playground：递归删除目录，遇到目录联接、符号链接只删除链接本身；RMDir /r 会进入目录联接删除目标中的文件
Function un.RmDirSafe
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  System::Call 'kernel32::GetFileAttributesW(w R0) i .R1'
  ${If} $R1 <> -1
    IntOp $R2 $R1 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
    ${If} $R2 <> 0
      RMDir $R0
    ${Else}
      ClearErrors
      FindFirst $R2 $R3 "$R0\*.*"
      ${DoUntil} ${Errors}
        ${If} $R3 != "."
        ${AndIf} $R3 != ".."
          System::Call 'kernel32::GetFileAttributesW(w "$R0\$R3") i .R1'
          IntOp $R1 $R1 & 0x10 ; FILE_ATTRIBUTE_DIRECTORY
          ${If} $R1 <> 0
            Push "$R0\$R3"
            Call un.RmDirSafe
          ${Else}
            Delete "$R0\$R3"
          ${EndIf}
        ${EndIf}
        ClearErrors
        FindNext $R2 $R3
      ${Loop}
      FindClose $R2
      RMDir $R0
    ${EndIf}
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

!macro RmDirSafe path
  Push "${path}"
  Call un.RmDirSafe
!macroend

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !insertmacro KillCliProcesses

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; GPT Image Playground：命令行程序
  Delete "$INSTDIR\bin\gpt-image-playground.exe"
  RMDir "$INSTDIR\bin"

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    ; GPT Image Playground：从 PATH 中移除 bin；更新时保留，由新版安装程序按上次的选择处理
    StrCpy $AddToPath 0
    Call un.UpdateUserPath

    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    ; GPT Image Playground：应用数据都在数据目录中，只删除它；
    ; downloads 和另选的保存目录中是用户保存的图片与备份，任何情况下都不删除。
    ; 更改过数据目录时，<安装目录>\data-dir 的第一行是新位置，读法与 data_dir/validate.rs 一致；省略盘符时补上
    ; 安装目录的盘符。该目录中可能还有别的东西，只在其中有 data.db 和 webview 时删除本应用的文件，
    ; 最后只删除空的目录本身。不勾选删除数据或更新时保留 data-dir
    ClearErrors
    FileOpen $0 "$INSTDIR\data-dir" r
    ${IfNot} ${Errors}
      ; 缓冲区比读入上限多几个字节且已清零，内容后总有结尾的 NUL
      System::Alloc 4098
      Pop $1
      System::Call 'kernel32::ReadFile(p r0, p r1, i 4095, *i .r2, p 0)'
      FileClose $0
      ; 在转换前按字节跳过 BOM：NSIS 的字符串比较会忽略 U+FEFF
      StrCpy $2 $1
      ${Do}
        System::Call '*$2(&i1 .r5, &i1 .r6, &i1 .r7)'
        IntOp $5 $5 & 0xFF
        IntOp $6 $6 & 0xFF
        IntOp $7 $7 & 0xFF
        ${If} $5 <> 0xEF
        ${OrIf} $6 <> 0xBB
        ${OrIf} $7 <> 0xBF
          ${ExitDo}
        ${EndIf}
        IntPtrOp $2 $2 + 3
      ${Loop}
      StrCpy $3 ""
      System::Call 'kernel32::MultiByteToWideChar(i 65001, i 0, p r2, i -1, w .r3, i ${NSIS_MAX_STRLEN})'
      System::Free $1
      ; 只取第一行；循环按长度结束，与空串比较对控制字符不可靠
      StrLen $6 $3
      StrCpy $4 0
      ${DoWhile} $4 < $6
        StrCpy $5 $3 1 $4
        ${IfThen} $5 == "$\n" ${|} StrCpy $6 $4 ${|}
        IntOp $4 $4 + 1
      ${Loop}
      StrCpy $3 $3 $6
      ; 去掉首尾的空格、\t、\r、\v、\f
      IntFmt $8 "%c" 11
      IntFmt $9 "%c" 12
      ${DoWhile} $6 > 0
        StrCpy $5 $3 1
        ${If} $5 != " "
        ${AndIf} $5 != "$\t"
        ${AndIf} $5 != "$\r"
        ${AndIf} $5 != $8
        ${AndIf} $5 != $9
          ${ExitDo}
        ${EndIf}
        StrCpy $3 $3 "" 1
        IntOp $6 $6 - 1
      ${Loop}
      ${DoWhile} $6 > 0
        StrCpy $5 $3 1 -1
        ${If} $5 != " "
        ${AndIf} $5 != "$\t"
        ${AndIf} $5 != "$\r"
        ${AndIf} $5 != $8
        ${AndIf} $5 != $9
          ${ExitDo}
        ${EndIf}
        StrCpy $3 $3 -1
        IntOp $6 $6 - 1
      ${Loop}
      StrCpy $5 $3 1
      StrCpy $6 $3 1 1
      ${If} $5 == "\"
        ; 省略了盘符时补上安装目录的盘符
        ${If} $6 != "\"
          StrCpy $5 $INSTDIR 2
          StrCpy $3 "$5$3"
        ${EndIf}
      ${Else}
        ; 只接受 X:\ 开头；PathGetDriveNumberW 在不以“盘符:”开头时返回 -1
        System::Call 'shlwapi::PathGetDriveNumberW(w r3) i .r5'
        StrCpy $6 $3 1 2
        ${If} $5 < 0
        ${OrIf} $6 != "\"
          StrCpy $3 ""
        ${EndIf}
      ${EndIf}
      StrLen $4 $3
      ${If} $4 > 3
        ${If} ${FileExists} "$3\data.db"
        ${AndIf} ${FileExists} "$3\webview\*.*"
          Delete "$3\data.db"
          Delete "$3\data.db-wal"
          Delete "$3\data.db-shm"
          Delete "$3\data.db-journal"
          Delete "$3\download-dir.txt"
          !insertmacro RmDirSafe "$3\images"
          !insertmacro RmDirSafe "$3\thumbnails"
          !insertmacro RmDirSafe "$3\tmp"
          !insertmacro RmDirSafe "$3\webview"
          !insertmacro RmDirSafe "$3\logs"
          !insertmacro RmDirSafe "$3\updates"
          RMDir "$3"
        ${Else}
          DetailPrint "$(uninstallSkipForeignDataDir)"
        ${EndIf}
      ${EndIf}
      Delete "$INSTDIR\data-dir"
    ${EndIf}
    !insertmacro RmDirSafe "$INSTDIR\data"
    RMDir "$INSTDIR"
    ; 窗口状态等插件数据写在下面两个目录；安装目录位于其中时不删除，避免连同用户文件一起删掉
    StrCpy $0 "$APPDATA\${BUNDLEID}\"
    StrLen $1 $0
    StrCpy $2 "$INSTDIR\" $1
    ${If} $2 != $0
      !insertmacro RmDirSafe "$APPDATA\${BUNDLEID}"
    ${EndIf}
    StrCpy $0 "$LOCALAPPDATA\${BUNDLEID}\"
    StrLen $1 $0
    StrCpy $2 "$INSTDIR\" $1
    ${If} $2 != $0
      !insertmacro RmDirSafe "$LOCALAPPDATA\${BUNDLEID}"
    ${EndIf}
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
