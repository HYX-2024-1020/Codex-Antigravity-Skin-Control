#ifndef PublishDir
  #error PublishDir is required
#endif
#ifndef OutputDir
  #error OutputDir is required
#endif
#ifndef AppVersion
  #error AppVersion is required
#endif

[Setup]
AppId={{76CF9AAE-A91A-4261-9D38-DA67204D55F1}
AppName=ChatGPT Skin Studio
AppVersion={#AppVersion}
AppVerName=ChatGPT Skin Studio V{#AppVersion}
AppPublisher=Skin Studio
DefaultDirName={localappdata}\Programs\ChatGptSkinStudio
DefaultGroupName=ChatGPT Skin Studio
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
OutputDir={#OutputDir}
OutputBaseFilename=ChatGptSkinStudio-{#AppVersion}-Windows-x64-Setup
SetupIconFile=..\assets\app.ico
UninstallDisplayIcon={app}\ChatGptSkinStudio.exe
VersionInfoVersion={#AppVersion}.0
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
CloseApplicationsFilter=ChatGptSkinStudio.exe,SkinRenderer.exe
RestartApplications=no
AppMutex=Local\ChatGptSkinStudio-1,Local\ChatGptSkinStudio-Runtime-1
UninstallDisplayName=ChatGPT Skin Studio V{#AppVersion}

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Default.isl,zh-CN.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："; Flags: unchecked

[Files]
Source: "{#PublishDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\ChatGPT Skin Studio"; Filename: "{app}\ChatGptSkinStudio.exe"
Name: "{group}\卸载 ChatGPT Skin Studio"; Filename: "{uninstallexe}"
Name: "{autodesktop}\ChatGPT Skin Studio"; Filename: "{app}\ChatGptSkinStudio.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\ChatGptSkinStudio.exe"; Description: "打开 ChatGPT Skin Studio"; Flags: nowait postinstall skipifsilent

[Code]
function CloseManager(): Boolean;
var
  ResultCode: Integer;
  Count: Integer;
begin
  Result := True;
  if FileExists(ExpandConstant('{app}\ChatGptSkinStudio.exe')) then
    Exec(ExpandConstant('{app}\ChatGptSkinStudio.exe'), '--shutdown', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Count := 0;
  while CheckForMutexes('Local\ChatGptSkinStudio-1,Local\ChatGptSkinStudio-Runtime-1') and (Count < 60) do
  begin
    Sleep(500);
    Count := Count + 1;
  end;
  Result := not CheckForMutexes('Local\ChatGptSkinStudio-1,Local\ChatGptSkinStudio-Runtime-1');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not CloseManager() then
    Result := '皮肤后台或控制台仍在退出，请稍后重试。官方 ChatGPT 客户端可以保持运行。';
end;

function InitializeUninstall(): Boolean;
begin
  Result := CloseManager();
  if not Result then
    MsgBox('请先退出 ChatGPT Skin Studio，再卸载。官方 ChatGPT 客户端可以保持运行。', mbInformation, MB_OK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'ChatGptSkinStudio');
end;
