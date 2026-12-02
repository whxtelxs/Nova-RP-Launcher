use super::{Endpoint, GameResult, Installation, LaunchResult, error};
use std::{
    ffi::OsStr,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    mem::size_of,
    os::windows::{ffi::OsStrExt, process::CommandExt},
    path::{Component, Path, PathBuf, Prefix},
    process::Command,
};
use tauri::{Manager, Window, path::BaseDirectory};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_CANCELLED, ERROR_ELEVATION_REQUIRED, INVALID_HANDLE_VALUE},
    Security::WinTrust::{
        WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO,
        WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE,
        WTD_STATEACTION_VERIFY, WTD_UI_NONE, WinVerifyTrust,
    },
    System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    },
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::{
        Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW},
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

const NOVA_SETTINGS: &str = r"Software\NOVA RP\Tauri Launcher";
const LEGACY_SETTINGS: &str = r"Software\GRAND RP\Launcher";
const RAGE_SETTINGS: &str = r"Software\RAGE-MP";
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn registry_path(key: &str, name: &str) -> Option<PathBuf> {
    let path: String = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(key)
        .ok()?
        .get_value(name)
        .ok()?;
    (!path.is_empty()).then(|| PathBuf::from(path))
}

pub(super) fn is_executable(path: &Path) -> bool {
    fn check(mut file: File) -> io::Result<bool> {
        let mut header = [0; 64];
        file.read_exact(&mut header)?;
        if &header[..2] != b"MZ" {
            return Ok(false);
        }
        let offset = u32::from_le_bytes([header[60], header[61], header[62], header[63]]);
        file.seek(SeekFrom::Start(u64::from(offset)))?;
        let mut signature = [0; 4];
        file.read_exact(&mut signature)?;
        Ok(signature == [b'P', b'E', 0, 0])
    }

    File::open(path).and_then(check).unwrap_or(false)
}

fn validate_directory(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    if !matches!(
        canonical.components().next(),
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
    ) {
        return None;
    }
    let display = canonical.to_str()?;
    let directory = PathBuf::from(display.strip_prefix(r"\\?\").unwrap_or(display));
    let updater = directory.join("updater.exe");
    let metadata = updater.symlink_metadata().ok()?;
    (metadata.is_file() && is_executable(&updater)).then_some(directory)
}

pub(super) fn save_directory(path: &Path) -> GameResult<Installation> {
    let directory = validate_directory(path).ok_or_else(|| {
        error(
            "invalid_path",
            "В выбранной папке нет рабочего updater.exe.",
        )
    })?;
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(NOVA_SETTINGS)
        .map_err(|_| error("configuration", "Не удалось сохранить папку RAGE MP."))?;
    key.set_value("ragePath", &directory.to_string_lossy().as_ref())
        .map_err(|_| error("configuration", "Не удалось сохранить папку RAGE MP."))?;
    Ok(Installation::Ready(directory))
}

pub(super) fn discover() -> Installation {
    if let Some(selected) = registry_path(NOVA_SETTINGS, "ragePath") {
        return validate_directory(&selected)
            .map(Installation::Ready)
            .unwrap_or(Installation::ChosenMissing(selected));
    }

    let default = format!(
        r"{}\RAGEMP",
        std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into())
    );
    [
        registry_path(LEGACY_SETTINGS, "ragempPath"),
        registry_path(RAGE_SETTINGS, "rage_path"),
        Some(PathBuf::from(default)),
        std::env::var_os("ProgramFiles").map(|root| PathBuf::from(root).join("RAGE Multiplayer")),
    ]
    .into_iter()
    .flatten()
    .find_map(|path| validate_directory(&path))
    .map(Installation::Ready)
    .unwrap_or(Installation::NotFound)
}

pub(super) fn detect(legacy_directory: Option<String>) -> GameResult<Installation> {
    if registry_path(NOVA_SETTINGS, "ragePath").is_none()
        && let Some(path) = legacy_directory
        && let Some(directory) = validate_directory(Path::new(&path))
    {
        return save_directory(&directory);
    }
    Ok(discover())
}

fn process_matches(pid: u32, expected: &Path) -> bool {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut path = vec![0; 32_768];
        let mut length = path.len() as u32;
        let success = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut length);
        CloseHandle(handle);
        success != 0
            && String::from_utf16_lossy(&path[..length as usize])
                .eq_ignore_ascii_case(&expected.to_string_lossy())
    }
}

fn game_is_running(updater: &Path) -> io::Result<bool> {
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = false;
        let mut valid = Process32FirstW(snapshot, &mut entry);
        while valid != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|character| *character == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]).to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "ragemp_v.exe" | "gta5.exe" | "gta5_enhanced.exe" | "novaconnect.exe"
            ) || (name == "updater.exe" && process_matches(entry.th32ProcessID, updater))
            {
                found = true;
                break;
            }
            valid = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        Ok(found)
    }
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain([0]).collect()
}

fn is_signed(path: &Path) -> bool {
    let path = wide(path.as_os_str());
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: path.as_ptr(),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    unsafe {
        let status = WinVerifyTrust(
            std::ptr::null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        );
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(
            std::ptr::null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        );
        status == 0
    }
}

pub(super) fn open_with_windows(window: &Window, executable: &Path) -> GameResult<()> {
    shell_execute(window, executable, None, "Не удалось открыть RAGE MP")
}

fn shell_parameters<'a>(args: impl IntoIterator<Item = &'a OsStr>) -> Vec<u16> {
    const QUOTE: u16 = b'"' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    let mut parameters = Vec::new();
    for arg in args {
        if !parameters.is_empty() {
            parameters.push(b' ' as u16);
        }
        parameters.push(QUOTE);
        let mut backslashes = 0;
        for unit in arg.encode_wide() {
            if unit == BACKSLASH {
                backslashes += 1;
                continue;
            }
            if unit == QUOTE {
                backslashes = backslashes * 2 + 1;
            }
            parameters.extend(std::iter::repeat_n(BACKSLASH, backslashes));
            backslashes = 0;
            parameters.push(unit);
        }
        parameters.extend(std::iter::repeat_n(BACKSLASH, backslashes * 2));
        parameters.push(QUOTE);
    }
    parameters.push(0);
    parameters
}

#[cfg(test)]
#[test]
fn shell_parameters_preserve_windows_paths() {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::{Foundation::LocalFree, UI::Shell::CommandLineToArgvW};

    let args = [
        "--rage-dir",
        r"C:\Игры\RAGE Multiplayer\",
        "--port",
        "22005",
    ];
    let mut command_line: Vec<u16> = "NovaConnect.exe ".encode_utf16().collect();
    command_line.extend(shell_parameters(args.map(OsStr::new)));
    let mut count = 0;
    let parsed = unsafe { CommandLineToArgvW(command_line.as_ptr(), &mut count) };
    assert!(!parsed.is_null());
    let decoded: Vec<_> = unsafe {
        std::slice::from_raw_parts(parsed, count as usize)
            .iter()
            .skip(1)
            .map(|&arg| {
                let length = (0..).take_while(|&index| *arg.add(index) != 0).count();
                std::ffi::OsString::from_wide(std::slice::from_raw_parts(arg, length))
            })
            .collect()
    };
    unsafe { LocalFree(parsed.cast()) };
    assert_eq!(decoded, args);
}

fn shell_execute(
    window: &Window,
    executable: &Path,
    elevated_parameters: Option<&[u16]>,
    failure_message: &str,
) -> GameResult<()> {
    let hwnd = window
        .hwnd()
        .map_err(|_| error("spawn", "Не удалось получить окно лаунчера."))?;
    let directory = wide(executable.parent().unwrap_or(executable).as_os_str());
    let executable = wide(executable.as_os_str());
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        hwnd: hwnd.0,
        lpVerb: if elevated_parameters.is_some() {
            windows_sys::w!("runas")
        } else {
            std::ptr::null()
        },
        lpFile: executable.as_ptr(),
        lpParameters: elevated_parameters.map_or(std::ptr::null(), |args| args.as_ptr()),
        lpDirectory: directory.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut info) } != 0 {
        return Ok(());
    }
    let failure = io::Error::last_os_error();
    if failure.raw_os_error() == Some(ERROR_CANCELLED as i32) {
        Err(error("elevation_cancelled", "Запуск отменён."))
    } else {
        Err(error("spawn", format!("{failure_message}: {failure}")))
    }
}

fn find_connector(window: &Window) -> Option<PathBuf> {
    let bundled = window
        .path()
        .resolve(
            "resources/cef-connect/NovaConnect.exe",
            BaseDirectory::Resource,
        )
        .ok();
    let installed = ["ProgramW6432", "ProgramFiles"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|root| {
            PathBuf::from(root).join(r"NOVA RP Launcher\resources\cef-connect\NovaConnect.exe")
        });
    bundled.into_iter().chain(installed).find(|path| {
        path.is_file()
            && path.with_file_name("_internal").join("agent.js").is_file()
            && is_signed(path)
    })
}

pub(super) fn start_client(window: &Window, endpoint: Endpoint) -> GameResult<LaunchResult> {
    let directory = match discover() {
        Installation::Ready(path) => path,
        Installation::ChosenMissing(path) => {
            return Err(error(
                "chosen_missing",
                format!("Папка RAGE MP недоступна: {}", path.display()),
            ));
        }
        Installation::NotFound => return Err(error("not_found", "RAGE Multiplayer не найден.")),
    };

    let updater = directory.join("updater.exe");
    if game_is_running(&updater)
        .map_err(|_| error("process", "Не удалось проверить запущенные процессы."))?
    {
        return Err(error(
            "already_running",
            "Игра или помощник NOVA RP уже запущены.",
        ));
    }

    if let Some(connector) = find_connector(window) {
        let failure_message = "Не удалось запустить помощник NOVA RP";
        let working_dir = connector
            .parent()
            .expect("installed connector has a parent");
        let mut command = Command::new(&connector);
        command
            .current_dir(working_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .arg("--rage-dir")
            .arg(&directory)
            .arg("--host")
            .arg(&endpoint.host)
            .arg("--port")
            .arg(endpoint.port.to_string())
            .arg("--owner-pid")
            .arg(std::process::id().to_string());
        if let Err(failure) = command.spawn() {
            if failure.raw_os_error() != Some(ERROR_ELEVATION_REQUIRED as i32) {
                return Err(error("spawn", format!("{failure_message}: {failure}")));
            }
            let parameters = shell_parameters(command.get_args());
            shell_execute(window, &connector, Some(&parameters), failure_message)?;
        }
        return Ok(LaunchResult::Started);
    }

    if let Err(failure) = Command::new(&updater).current_dir(directory).spawn() {
        if failure.raw_os_error() == Some(ERROR_ELEVATION_REQUIRED as i32) {
            open_with_windows(window, &updater)?;
        } else {
            return Err(error(
                "spawn",
                format!("Не удалось запустить RAGE MP: {failure}"),
            ));
        }
    }
    Ok(LaunchResult::DirectConnect {
        address: format!("{}:{}", endpoint.host, endpoint.port),
    })
}
