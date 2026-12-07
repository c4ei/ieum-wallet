use serde_json::{json, Value};
use std::fs;
use std::fs::OpenOptions;
use std::io::Write;
#[cfg(feature = "embedded-core")]
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
#[cfg(feature = "embedded-core")]
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
#[cfg(feature = "embedded-core")]
use tauri_plugin_shell::{process::CommandChild, ShellExt};
use url::Url;

#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;

const VAULT_FILE: &str = "wallet.aahvault";
const CALL_AUDIT_FILE: &str = "call-audit.jsonl";
const CEX_BASE_URL: &str = "https://cex.aah.name";
const IEUM_MANAGER_HOST: &str = "iem.aah.name";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WalletUpdateStatus {
    current_version: String,
    latest_version: String,
    update_available: bool,
}

#[tauri::command]
async fn check_wallet_update(app: AppHandle) -> Result<WalletUpdateStatus, String> {
    let current_version = app.package_info().version.to_string();

    #[cfg(desktop)]
    {
        let update = app
            .updater()
            .map_err(|error| format!("업데이트 기능 초기화 실패: {error}"))?
            .check()
            .await
            .map_err(|error| format!("최신 버전 확인 실패: {error}"))?;
        let latest_version = update
            .as_ref()
            .map_or_else(|| current_version.clone(), |item| item.version.to_string());
        Ok(WalletUpdateStatus {
            current_version,
            latest_version,
            update_available: update.is_some(),
        })
    }

    #[cfg(not(desktop))]
    Ok(WalletUpdateStatus {
        latest_version: current_version.clone(),
        current_version,
        update_available: false,
    })
}

#[tauri::command]
async fn install_wallet_update(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let Some(update) = app
            .updater()
            .map_err(|error| format!("업데이트 기능 초기화 실패: {error}"))?
            .check()
            .await
            .map_err(|error| format!("최신 버전 확인 실패: {error}"))?
        else {
            return Err("이미 최신 버전을 사용하고 있습니다.".to_string());
        };

        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|error| format!("업데이트 다운로드 또는 설치 실패: {error}"))?;
        app.restart();
    }

    #[cfg(not(desktop))]
    Err("모바일 앱 업데이트는 앱 배포 페이지에서 진행해 주세요.".to_string())
}

#[cfg(feature = "embedded-core")]
struct EmbeddedCore(Mutex<Option<CommandChild>>);

#[cfg(feature = "embedded-core")]
fn local_core_is_running() -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], 8989));
    TcpStream::connect_timeout(&address, std::time::Duration::from_millis(250)).is_ok()
}

#[cfg(feature = "embedded-core")]
fn start_embedded_core(app: &AppHandle) -> Result<Option<CommandChild>, String> {
    if local_core_is_running() {
        println!("[내장 Core] 127.0.0.1:8989에서 실행 중인 IEUM Core를 사용합니다.");
        return Ok(None);
    }

    let core_directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("내장 Core 데이터 경로 확인 실패: {error}"))?
        .join("core");
    fs::create_dir_all(&core_directory)
        .map_err(|error| format!("내장 Core 데이터 폴더 생성 실패: {error}"))?;
    if let Some(install_directory) = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))
    {
        copy_legacy_core_keys(&install_directory, &core_directory)?;
    }

    let (mut events, child) = app
        .shell()
        .sidecar("ieum-chain")
        .map_err(|error| format!("내장 Core 실행 파일 확인 실패: {error}"))?
        // Core 1.0.20.0+는 이 폴더를 인스턴스 폴더로 씁니다(이전 Core는 설치 폴더를 썼음).
        .env("IEUM_INSTANCE_DIR", core_directory.to_string_lossy().to_string())
        .current_dir(core_directory)
        .args(["--mode", "client"])
        .spawn()
        .map_err(|error| format!("내장 Core 시작 실패: {error}"))?;

    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line)
                | tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    eprintln!("[내장 Core] {}", String::from_utf8_lossy(&line));
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(status) => {
                    eprintln!("[내장 Core] 종료됨: {status:?}");
                }
                _ => {}
            }
        }
    });
    Ok(Some(child))
}

#[cfg(feature = "embedded-core")]
fn stop_embedded_core(app: &AppHandle) {
    if let Some(state) = app.try_state::<EmbeddedCore>() {
        if let Ok(mut child) = state.0.lock() {
            if let Some(process) = child.take() {
                let _ = process.kill();
            }
        }
    }
}

#[cfg_attr(not(feature = "embedded-core"), allow(dead_code))]
/// 이전 Core가 설치 폴더에 만든 키(노드 지갑·PeerId)를 앱 데이터 폴더로 한 번만 복사합니다.
/// 원본은 지우지 않으며, 대상에 키 폴더가 이미 있으면 아무것도 하지 않습니다.
#[cfg_attr(not(feature = "embedded-core"), allow(dead_code))]
fn copy_legacy_core_keys(install_directory: &Path, core_directory: &Path) -> Result<(), String> {
    let source = install_directory.join("data/keys");
    let target = core_directory.join("data/keys");
    if target.exists() || !source.is_dir() || source == target {
        return Ok(());
    }
    let entries = fs::read_dir(&source).map_err(|error| format!("이전 Core 키 폴더 읽기 실패: {error}"))?;
    fs::create_dir_all(&target).map_err(|error| format!("Core 키 폴더 생성 실패: {error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.file_type().map_err(|error| error.to_string())?.is_file() {
            fs::copy(entry.path(), target.join(entry.file_name()))
                .map_err(|error| format!("이전 Core 키 복사 실패: {error}"))?;
        }
    }
    Ok(())
}

// 내장 Core가 시작할 때 읽는 보상 주소 연결 파일입니다(Core의 reward_link.rs와 같은 경로·형식).
const REWARD_LINK_RELATIVE: &str = "data/keys/reward_link.json";

#[cfg_attr(not(feature = "embedded-core"), allow(dead_code))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RewardLinkFile<'a> {
    reward_address: &'a str,
    peer_id: &'a str,
    reward_signature_hex: &'a str,
}

#[cfg_attr(not(feature = "embedded-core"), allow(dead_code))]
/// 서명 검증은 Core가 시작할 때 다시 하므로, 여기서는 파일에 이상한 값이 들어가지 않게만 막습니다.
fn validate_reward_link(address: &str, peer_id: &str, signature_hex: &str) -> Result<(), String> {
    let lower_hex = |value: &str| value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    // ieum1(ML-DSA) 주소도 받습니다. 서명 자체는 Core가 연결 파일을 읽을 때 검증합니다.
    let bech32 = |b: u8| b"qpzry9x8gf2tvdw0s3jn54khce6mua7l".contains(&b);
    let is_pq = address.len() == 64 && address.starts_with("ieum1") && address[5..].bytes().all(bech32);
    let is_legacy = address.len() == 42 && address.starts_with("0x") && lower_hex(&address[2..]);
    if !is_pq && !is_legacy {
        return Err("보상 주소 형식이 올바르지 않습니다.".into());
    }
    // libp2p PeerId(base58btc)
    let base58 = |b: u8| b.is_ascii_alphanumeric() && !matches!(b, b'0' | b'O' | b'I' | b'l');
    if !(40..=64).contains(&peer_id.len()) || !peer_id.bytes().all(base58) {
        return Err("노드 PeerId 형식이 올바르지 않습니다.".into());
    }
    // secp256k1: 공개키 65 + r + s, ML-DSA-44/65: 공개키 ‖ 서명
    let signature_length_ok = if is_pq {
        matches!(signature_hex.len(), 7_464 | 10_522)
    } else {
        signature_hex.len() == 258
    };
    if !signature_length_ok || !lower_hex(signature_hex) {
        return Err("보상 주소 서명 형식이 올바르지 않습니다.".into());
    }
    Ok(())
}

#[cfg_attr(not(feature = "embedded-core"), allow(dead_code))]
fn write_reward_link(core_directory: &Path, address: &str, peer_id: &str, signature_hex: &str) -> Result<(), String> {
    validate_reward_link(address, peer_id, signature_hex)?;
    let path = core_directory.join(REWARD_LINK_RELATIVE);
    let parent = path.parent().ok_or("연결 파일 경로 오류")?;
    fs::create_dir_all(parent).map_err(|error| format!("Core 키 폴더 생성 실패: {error}"))?;
    let body = serde_json::to_string_pretty(&RewardLinkFile {
        reward_address: address,
        peer_id,
        reward_signature_hex: signature_hex,
    })
    .map_err(|error| error.to_string())?;
    // 쓰다 끊겨도 Core가 반쪽 파일을 읽지 않도록 임시 파일 후 교체합니다.
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, body).map_err(|error| format!("연결 파일 저장 실패: {error}"))?;
    fs::rename(&temporary, &path).map_err(|error| format!("연결 파일 교체 실패: {error}"))
}

#[cfg(feature = "embedded-core")]
fn embedded_core_directory(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("core"))
        .map_err(|error| format!("내장 Core 데이터 경로 확인 실패: {error}"))
}

/// 지갑이 직접 띄운 Core만 재시작합니다. 따로 실행 중인 Core는 이 파일을 읽지 않습니다.
#[cfg(feature = "embedded-core")]
fn restart_embedded_core(app: &AppHandle) -> Result<(), String> {
    let state = app.try_state::<EmbeddedCore>().ok_or("내장 Core 상태가 없습니다.")?;
    let mut child = state.0.lock().map_err(|_| "내장 Core 잠금 오류")?;
    let process = child
        .take()
        .ok_or("따로 실행 중인 IEUM Core를 사용하고 있어 지갑에서 보상 주소를 바꿀 수 없습니다.")?;
    let _ = process.kill();
    for _ in 0..40 {
        if !local_core_is_running() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    *child = start_embedded_core(app)?;
    Ok(())
}

#[cfg(feature = "embedded-core")]
fn ensure_owned_core(app: &AppHandle) -> Result<(), String> {
    let state = app.try_state::<EmbeddedCore>().ok_or("내장 Core 상태가 없습니다.")?;
    let owned = state.0.lock().map_err(|_| "내장 Core 잠금 오류")?.is_some();
    if owned {
        Ok(())
    } else {
        Err("따로 실행 중인 IEUM Core를 사용하고 있어 지갑에서 보상 주소를 바꿀 수 없습니다.".into())
    }
}

#[tauri::command]
async fn link_node_reward(
    app: AppHandle,
    reward_address: String,
    peer_id: String,
    reward_signature_hex: String,
) -> Result<(), String> {
    #[cfg(feature = "embedded-core")]
    {
        ensure_owned_core(&app)?;
        write_reward_link(&embedded_core_directory(&app)?, &reward_address, &peer_id, &reward_signature_hex)?;
        restart_embedded_core(&app)
    }
    #[cfg(not(feature = "embedded-core"))]
    {
        let _ = (app, reward_address, peer_id, reward_signature_hex);
        Err("Normal 지갑에서만 노드 보상 주소를 연결할 수 있습니다.".into())
    }
}

/// 백업할 파일 하나를 고릅니다. 내장 Core가 이 절대 경로를 읽어 암호화합니다.
#[tauri::command]
async fn pick_backup_file(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(feature = "embedded-core")]
    {
        use tauri_plugin_dialog::DialogExt;
        let picked = app.dialog().file().set_title("백업할 파일 선택").blocking_pick_file();
        picked
            .map(|path| path.into_path().map(|p| p.to_string_lossy().to_string()))
            .transpose()
            .map_err(|error| format!("파일 경로 확인 실패: {error}"))
    }
    #[cfg(not(feature = "embedded-core"))]
    {
        let _ = app;
        Err("Normal 지갑에서만 파일 백업을 쓸 수 있습니다.".into())
    }
}

/// 복원 파일을 저장할 폴더를 고릅니다.
#[tauri::command]
async fn pick_restore_folder(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(feature = "embedded-core")]
    {
        use tauri_plugin_dialog::DialogExt;
        let picked = app.dialog().file().set_title("복원할 폴더 선택").blocking_pick_folder();
        picked
            .map(|path| path.into_path().map(|p| p.to_string_lossy().to_string()))
            .transpose()
            .map_err(|error| format!("폴더 경로 확인 실패: {error}"))
    }
    #[cfg(not(feature = "embedded-core"))]
    {
        let _ = app;
        Err("Normal 지갑에서만 파일 복원을 쓸 수 있습니다.".into())
    }
}

#[tauri::command]
async fn unlink_node_reward(app: AppHandle) -> Result<(), String> {
    #[cfg(feature = "embedded-core")]
    {
        ensure_owned_core(&app)?;
        let path = embedded_core_directory(&app)?.join(REWARD_LINK_RELATIVE);
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("연결 파일 삭제 실패: {error}")),
        }
        restart_embedded_core(&app)
    }
    #[cfg(not(feature = "embedded-core"))]
    {
        let _ = app;
        Err("Normal 지갑에서만 노드 보상 주소를 바꿀 수 있습니다.".into())
    }
}

fn vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(VAULT_FILE))
        .map_err(|error| format!("지갑 저장 경로를 찾지 못했습니다: {error}"))
}

fn write_vault(path: &Path, contents: &str) -> Result<(), String> {
    if contents.len() > 128 * 1024 {
        return Err("지갑 파일 크기가 비정상적으로 큽니다.".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("지갑 폴더 생성 실패: {error}"))?;
    }
    // 임시 파일을 먼저 완성하고 rename하여 중간에 앱이 종료돼도 손상을 줄입니다.
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, contents).map_err(|error| format!("임시 지갑 저장 실패: {error}"))?;
    fs::rename(&temporary, path).map_err(|error| format!("지갑 저장 완료 처리 실패: {error}"))
}

fn append_call_audit(path: &Path, event: &Value) -> Result<(), String> {
    const ALLOWED_EVENTS: &[&str] = &[
        "permission_granted",
        "permission_denied",
        "call_started",
        "connected",
        "call_ended",
        "call_failed",
    ];
    let event_name = event.get("event").and_then(Value::as_str).unwrap_or("");
    let call_id = event.get("callId").and_then(Value::as_str).unwrap_or("");
    let room_id = event.get("roomId").and_then(Value::as_str).unwrap_or("");
    let occurred_at = event
        .get("occurredAt")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !ALLOWED_EVENTS.contains(&event_name)
        || call_id.is_empty()
        || call_id.len() > 80
        || room_id.is_empty()
        || room_id.len() > 256
        || occurred_at.is_empty()
    {
        return Err("통화 감사 이벤트 형식이 올바르지 않습니다.".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("감사 폴더 생성 실패: {error}"))?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| format!("감사 파일 열기 실패: {error}"))?;
    serde_json::to_writer(&mut file, event)
        .map_err(|error| format!("감사 기록 변환 실패: {error}"))?;
    file.write_all(b"\n")
        .map_err(|error| format!("감사 기록 저장 실패: {error}"))
}

#[tauri::command]
fn write_call_audit(app: AppHandle, event: Value) -> Result<(), String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("감사 저장 경로를 찾지 못했습니다: {error}"))?
        .join(CALL_AUDIT_FILE);
    append_call_audit(&path, &event)
}

fn call_audit_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(CALL_AUDIT_FILE))
        .map_err(|error| format!("감사 저장 경로를 찾지 못했습니다: {error}"))
}

fn read_call_audit_file(path: &Path) -> Result<Vec<Value>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path).map_err(|error| format!("감사 기록 읽기 실패: {error}"))?;
    let mut entries = raw
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            serde_json::from_str::<Value>(line)
                .map_err(|error| format!("감사 기록 형식 오류: {error}"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if entries.len() > 200 {
        entries.drain(..entries.len() - 200);
    }
    entries.reverse();
    Ok(entries)
}

#[tauri::command]
fn read_call_audit(app: AppHandle) -> Result<Vec<Value>, String> {
    read_call_audit_file(&call_audit_path(&app)?)
}

#[tauri::command]
fn clear_call_audit(app: AppHandle) -> Result<(), String> {
    let path = call_audit_path(&app)?;
    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("감사 기록 삭제 실패: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
fn vault_exists(app: AppHandle) -> Result<bool, String> {
    Ok(vault_path(&app)?.exists())
}

#[tauri::command]
fn save_vault(app: AppHandle, contents: String) -> Result<(), String> {
    write_vault(&vault_path(&app)?, &contents)
}

#[tauri::command]
fn load_vault(app: AppHandle) -> Result<String, String> {
    fs::read_to_string(vault_path(&app)?).map_err(|error| format!("지갑 읽기 실패: {error}"))
}

#[tauri::command]
fn delete_vault(app: AppHandle) -> Result<(), String> {
    let path = vault_path(&app)?;
    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("지갑 초기화 실패: {error}"))?;
    }
    Ok(())
}

fn validate_rpc_url(value: &str) -> Result<Url, String> {
    let parsed = Url::parse(value).map_err(|_| "RPC 주소 형식이 올바르지 않습니다.")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("RPC 주소는 http 또는 https만 사용할 수 있습니다.".into());
    }
    if parsed.username() != "" || parsed.password().is_some() {
        return Err("사용자 정보가 포함된 RPC 주소는 사용할 수 없습니다.".into());
    }
    Ok(parsed)
}

fn validate_manager_url(value: &str) -> Result<Url, String> {
    let parsed = Url::parse(value).map_err(|_| "Manager 주소 형식이 올바르지 않습니다.")?;
    if parsed.scheme() != "https" || parsed.host_str() != Some(IEUM_MANAGER_HOST) {
        return Err("공식 IEUM Manager HTTPS 주소만 사용할 수 있습니다.".into());
    }
    if parsed.username() != "" || parsed.password().is_some() {
        return Err("사용자 정보가 포함된 Manager 주소는 사용할 수 없습니다.".into());
    }
    Ok(parsed)
}

#[tauri::command]
async fn manager_address_history(
    manager_url: String,
    address: String,
    limit: u16,
) -> Result<Value, String> {
    if !address.starts_with("0x")
        || address.len() != 42
        || !address[2..].bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("조회할 IEUM 주소가 올바르지 않습니다.".into());
    }
    let mut url = validate_manager_url(&manager_url)?;
    url.set_path(&format!("/api/explorer/address/{}", address.to_lowercase()));
    url.query_pairs_mut()
        .append_pair("limit", &limit.clamp(1, 100).to_string());
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|error| format!("Manager 조회 클라이언트 생성 실패: {error}"))?
        .get(url)
        .send()
        .await
        .map_err(|error| format!("받은 거래 조회 실패: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Manager 응답 읽기 실패: {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "받은 거래 조회 HTTP {}: {}",
            status.as_u16(),
            response_preview(&body)
        ));
    }
    serde_json::from_str(&body).map_err(|error| format!("Manager 거래 응답 형식 오류: {error}"))
}

#[tauri::command]
async fn rpc_call(
    rpc_url: String,
    method: String,
    params: Vec<Value>,
    id: u64,
) -> Result<Value, String> {
    let url = validate_rpc_url(&rpc_url)?;
    // 임의의 메서드를 호출하지 못하게 지갑에 필요한 읽기/전송 메서드만 허용합니다.
    const ALLOWED: &[&str] = &[
        "eth_chainId",
        "eth_getBalance",
        "eth_getTransactionCount",
        "eth_sendRawTransaction",
        "eth_getTransactionByHash",
        "eth_getTransactionReceipt",
        "eth_blockNumber",
        // 읽기 전용 계약 조회(.ieum 이름·공증·안전거래)와 계약 거래 전 시뮬레이션
        "eth_call",
        "eth_estimateGas",
        "ieum_nodeStatus",
        // Normal 지갑 "내 노드" 카드의 잠긴 적립·담보 조회
        "ieum_accrualStatus",
        "ieum_peerInfo",
        "ieum_syncStatus",
        "ieum_finalizedBlock",
        "ieum_networkIdentity",
        "ieum_protocolVersion",
        "ieum_recoveryStatus",
        "ieum_getRecoveryByTransaction",
        "ieum_sendCommunication",
        "ieum_pollCommunication",
        // ieum1(ML-DSA)·0x→ieum1 이관 송금과 ieum1 계약 호출 제출
        "ieum_sendSignedTransaction",
        // v12 바이트당 수수료 계산
        "ieum_feeQuote",
    ];
    if !ALLOWED.contains(&method.as_str()) {
        return Err(format!("지갑에서 허용하지 않은 RPC 메서드입니다: {method}"));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| format!("HTTP 클라이언트 생성 실패: {error}"))?;
    let response = client
        .post(url)
        .json(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
        .send()
        .await
        .map_err(|error| format!("IEUM 노드 연결 실패: {error}"))?;
    let status = response.status();
    let response_text = response
        .text()
        .await
        .map_err(|error| format!("IEUM 노드 응답 읽기 실패(HTTP {status}): {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "IEUM 노드 HTTP 오류: {status}. 서버 응답: {}",
            response_preview(&response_text)
        ));
    }
    if response_text.trim().is_empty() {
        return Err(format!(
            "IEUM 노드가 빈 응답을 반환했습니다(HTTP {status})."
        ));
    }
    serde_json::from_str::<Value>(&response_text).map_err(|error| {
        format!(
            "IEUM 노드가 JSON이 아닌 응답을 반환했습니다(HTTP {status}): {error}. 서버 응답: {}",
            response_preview(&response_text)
        )
    })
}

fn validate_cex_path(path: &str) -> Result<Url, String> {
    if !path.starts_with("/api/v1/simple-swap/") || path.contains("..") {
        return Err("허용하지 않은 CEX API 경로입니다.".into());
    }
    Url::parse(&format!("{CEX_BASE_URL}{path}"))
        .map_err(|error| format!("CEX API 주소 오류: {error}"))
}

#[tauri::command]
async fn cex_call(path: String, method: String, body: Option<Value>) -> Result<Value, String> {
    let url = validate_cex_path(&path)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|error| format!("CEX 연결 준비 실패: {error}"))?;
    let request = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url).json(&body.unwrap_or(Value::Null)),
        _ => return Err("CEX API는 GET과 POST만 허용합니다.".into()),
    };
    let response = request
        .send()
        .await
        .map_err(|error| format!("CEX 연결 실패: {error}"))?;
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let response_text = response
        .text()
        .await
        .map_err(|error| format!("CEX 응답 읽기 실패(HTTP {status}): {error}"))?;

    if !status.is_success() {
        let detail = cex_error_detail(&response_text);
        if status == reqwest::StatusCode::NOT_FOUND {
            return Err(format!(
                "CEX 간편교환 API가 아직 서버에 배포되지 않았습니다(HTTP {status}). \
                 cex.aah.name에 {path} 구현 또는 Caddy 연결이 필요합니다. 서버 응답: {detail}"
            ));
        }
        return Err(format!("CEX 오류(HTTP {status}): {detail}"));
    }

    if response_text.trim().is_empty() {
        return Err(format!(
            "CEX가 빈 응답을 반환했습니다(HTTP {status}). API 서버 또는 Caddy 연결을 확인해 주세요."
        ));
    }

    serde_json::from_str::<Value>(&response_text).map_err(|error| {
        let preview = response_preview(&response_text);
        format!(
            "CEX가 JSON이 아닌 응답을 반환했습니다(HTTP {status}, Content-Type: {content_type}): \
             {error}. 서버 응답: {preview}"
        )
    })
}

fn cex_error_detail(text: &str) -> String {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|value| {
            value
                .get("message")
                .or_else(|| value.get("error"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| response_preview(text))
}

fn response_preview(text: &str) -> String {
    let single_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if single_line.is_empty() {
        return "(응답 본문 없음)".into();
    }
    const MAX_CHARS: usize = 240;
    let mut preview = single_line.chars().take(MAX_CHARS).collect::<String>();
    if single_line.chars().count() > MAX_CHARS {
        preview.push('…');
    }
    preview
}

#[tauri::command]
fn open_aah_site(app: AppHandle) -> Result<(), String> {
    #[cfg(mobile)]
    {
        // 모바일은 다중 WebView 창 대신 운영체제 기본 브라우저를 사용합니다.
        // 원격 사이트가 지갑 WebView 및 Tauri IPC와 섞이지 않도록 하기 위한 분기입니다.
        return app
            .opener()
            .open_url("https://aah.name", None::<&str>)
            .map_err(|error| format!("기본 브라우저 열기 실패: {error}"));
    }

    #[cfg(desktop)]
    {
        if let Some(window) = app.get_webview_window("aah-site") {
            window
                .set_focus()
                .map_err(|error| format!("사이트 창 열기 실패: {error}"))?;
            return Ok(());
        }

        let url =
            Url::parse("https://aah.name").map_err(|error| format!("사이트 주소 오류: {error}"))?;
        // 원격 사이트는 main 지갑 창과 분리하며 capabilities에 등록하지 않아 IPC를 사용할 수 없습니다.
        WebviewWindowBuilder::new(&app, "aah-site", WebviewUrl::External(url))
            .title("IEUM 공식 사이트")
            .inner_size(1100.0, 760.0)
            .min_inner_size(360.0, 640.0)
            .build()
            .map_err(|error| format!("IEUM 사이트 창 생성 실패: {error}"))?;
        Ok(())
    }
}

#[tauri::command]
fn open_ieum_explorer(app: AppHandle) -> Result<(), String> {
    open_safe_site(
        app,
        "ieum-yard",
        "https://iem.aah.name/",
        "이음마당 · 지급 상태",
    )
}

/// 이음 탐색기의 사용자 페이지를 별도 창으로 엽니다. 허용 목록 밖의 경로는 열지 않습니다.
#[tauri::command]
fn open_ieum_page(app: AppHandle, page: String) -> Result<(), String> {
    let (path, title) = ieum_page(&page).ok_or("허용되지 않은 페이지입니다.")?;
    let label = format!("ieum-{page}");
    open_safe_site(app, &label, &format!("https://iem.aah.name{path}"), title)
}

fn ieum_page(page: &str) -> Option<(&'static str, &'static str)> {
    match page {
        "learn" => Some(("/learn", "이음 배우기")),
        "checkin" => Some(("/checkin", "이음 출석 체크")),
        "names" => Some(("/names", ".ieum 이름 서비스")),
        "transparency" => Some(("/transparency", "이음 투명성 대시보드")),
        "dev" => Some(("/dev", "이음 개발 놀이터")),
        "proof" => Some(("/proof", "이음 파일 공증")),
        "escrow" => Some(("/escrow", "이음 안전거래")),
        _ => None,
    }
}

/// 내 노드 보상 주소를 이음 탐색기 주소 페이지로 엽니다.
#[tauri::command]
fn open_ieum_address(app: AppHandle, address: String) -> Result<(), String> {
    let address = valid_explorer_address(&address)?;
    let label = format!("ieum-address-{address}");
    open_safe_site(
        app,
        &label,
        &format!("https://iem.aah.name/address/{address}"),
        "이음 탐색기 · 주소",
    )
}

fn valid_explorer_address(address: &str) -> Result<String, String> {
    let hex = address
        .strip_prefix("0x")
        .ok_or("0x로 시작하는 주소가 아닙니다.")?;
    if hex.len() != 40 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("잘못된 주소입니다.".into());
    }
    Ok(format!("0x{}", hex.to_ascii_lowercase()))
}

/// Light 지갑의 "Normal로 노드 보상 받기" 안내에서 공식 릴리스 페이지를 기본 브라우저로 엽니다.
#[tauri::command]
fn open_normal_download(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(NORMAL_DOWNLOAD_URL, None::<&str>)
        .map_err(|error| format!("기본 브라우저 열기 실패: {error}"))
}

const NORMAL_DOWNLOAD_URL: &str =
    "https://github.com/c4ei/ieum-wallet/releases/tag/wallet-normal-latest";

#[tauri::command]
fn open_aah_club(app: AppHandle) -> Result<(), String> {
    open_safe_site(
        app,
        "aah-club",
        "https://aah.name/club",
        "AAH 길드 커뮤니티",
    )
}

fn open_safe_site(app: AppHandle, label: &str, address: &str, title: &str) -> Result<(), String> {
    #[cfg(mobile)]
    {
        return app
            .opener()
            .open_url(address, None::<&str>)
            .map_err(|error| format!("기본 브라우저 열기 실패: {error}"));
    }

    #[cfg(desktop)]
    {
        if let Some(window) = app.get_webview_window(label) {
            window
                .set_focus()
                .map_err(|error| format!("사이트 창 열기 실패: {error}"))?;
            return Ok(());
        }
        let url = Url::parse(address).map_err(|error| format!("사이트 주소 오류: {error}"))?;
        WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
            .title(title)
            .inner_size(1100.0, 760.0)
            .min_inner_size(360.0, 640.0)
            .build()
            .map_err(|error| format!("사이트 창 생성 실패: {error}"))?;
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(feature = "embedded-core")]
    let builder = builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init());

    let builder = builder
        .setup(|app| {
            #[cfg(feature = "embedded-core")]
            {
                let child = start_embedded_core(app.handle())?;
                app.manage(EmbeddedCore(Mutex::new(child)));
            }
            #[cfg(desktop)]
            {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_exists,
            save_vault,
            load_vault,
            delete_vault,
            rpc_call,
            manager_address_history,
            cex_call,
            write_call_audit,
            read_call_audit,
            clear_call_audit,
            open_aah_site,
            open_ieum_explorer,
            open_ieum_page,
            open_ieum_address,
            open_normal_download,
            link_node_reward,
            unlink_node_reward,
            pick_backup_file,
            pick_restore_folder,
            open_aah_club,
            check_wallet_update,
            install_wallet_update
        ]);

    #[cfg(feature = "embedded-core")]
    let builder = builder.on_window_event(|window, event| {
        if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
            stop_embedded_core(window.app_handle());
        }
    });

    builder
        .run(tauri::generate_context!())
        .expect("IEUM Wallet 실행 중 오류가 발생했습니다.");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_core_keys_are_copied_once() {
        let install = tempfile::tempdir().unwrap();
        let core = tempfile::tempdir().unwrap();
        fs::create_dir_all(install.path().join("data/keys")).unwrap();
        fs::write(install.path().join("data/keys/node_wallet.keystore"), "old").unwrap();
        copy_legacy_core_keys(install.path(), core.path()).unwrap();
        assert_eq!(fs::read_to_string(core.path().join("data/keys/node_wallet.keystore")).unwrap(), "old");
        assert!(install.path().join("data/keys/node_wallet.keystore").exists());
        fs::write(install.path().join("data/keys/node_wallet.keystore"), "new").unwrap();
        copy_legacy_core_keys(install.path(), core.path()).unwrap();
        assert_eq!(fs::read_to_string(core.path().join("data/keys/node_wallet.keystore")).unwrap(), "old");
    }

    #[test]
    fn reward_link_file_rejects_bad_values_and_writes_core_format() {
        let address = "0x00000000000000000000000000000000000000ab";
        let peer = "12D3KooWAbCdEfGhJkLmNpQrStUvWxYz123456789aBcDeFgHi";
        let signature = "a".repeat(258);
        let dir = tempfile::tempdir().unwrap();
        assert!(write_reward_link(dir.path(), "0x00000000000000000000000000000000000000AB", peer, &signature).is_err());
        assert!(write_reward_link(dir.path(), address, "../../etc", &signature).is_err());
        assert!(write_reward_link(dir.path(), address, peer, &"a".repeat(257)).is_err());
        write_reward_link(dir.path(), address, peer, &signature).unwrap();
        let saved: Value =
            serde_json::from_str(&fs::read_to_string(dir.path().join(REWARD_LINK_RELATIVE)).unwrap()).unwrap();
        assert_eq!(saved, json!({ "rewardAddress": address, "peerId": peer, "rewardSignatureHex": signature }));
        // ieum1(ML-DSA-44) 주소는 공개키 ‖ 서명 길이(7,464 hex)를 받습니다.
        let pq = "ieum1qxz6nwxygaagc5s0pgn9xzrvmjkmsfcg2dj82n3erlhktw28j3zswm776y6";
        assert!(validate_reward_link(pq, peer, &"a".repeat(7_464)).is_ok());
        assert!(validate_reward_link(pq, peer, &signature).is_err());
        assert!(validate_reward_link(&pq.to_uppercase(), peer, &"a".repeat(7_464)).is_err());
    }

    #[test]
    fn explorer_address_must_be_a_hex_account() {
        assert_eq!(
            valid_explorer_address("0xABCDEF0000000000000000000000000000000001").unwrap(),
            "0xabcdef0000000000000000000000000000000001"
        );
        assert!(valid_explorer_address("abcdef0000000000000000000000000000000001").is_err());
        assert!(valid_explorer_address("0x1234/../admin").is_err());
    }

    #[test]
    fn ieum_pages_are_allowlisted() {
        assert_eq!(ieum_page("checkin").map(|p| p.0), Some("/checkin"));
        assert_eq!(ieum_page("escrow").map(|p| p.0), Some("/escrow"));
        assert_eq!(ieum_page("proof").map(|p| p.0), Some("/proof"));
        assert!(ieum_page("admin").is_none());
        assert!(ieum_page("../admin").is_none());
        assert!(ieum_page("").is_none());
    }

    #[test]
    fn rpc_url_rejects_unsafe_schemes_and_credentials() {
        assert!(validate_rpc_url("http://127.0.0.1:8545").is_ok());
        assert!(validate_rpc_url("file:///etc/passwd").is_err());
        assert!(validate_rpc_url("http://user:pass@127.0.0.1:8545").is_err());
    }

    #[test]
    fn manager_history_only_allows_the_official_https_host() {
        assert!(validate_manager_url("https://iem.aah.name").is_ok());
        assert!(validate_manager_url("http://iem.aah.name").is_err());
        assert!(validate_manager_url("https://iem.aah.name.evil.example").is_err());
        assert!(validate_manager_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn cex_proxy_only_allows_simple_swap_api() {
        assert!(validate_cex_path("/api/v1/simple-swap/status/s1").is_ok());
        assert!(validate_cex_path("/api/v1/price").is_err());
        assert!(validate_cex_path("/api/v1/simple-swap/../admin").is_err());
    }

    #[test]
    fn cex_error_detail_supports_json_html_and_empty_bodies() {
        assert_eq!(cex_error_detail(r#"{"message":"not found"}"#), "not found");
        assert_eq!(
            cex_error_detail("<html><body>404 Not Found</body></html>"),
            "<html><body>404 Not Found</body></html>"
        );
        assert_eq!(cex_error_detail(""), "(응답 본문 없음)");
    }

    #[test]
    fn response_preview_is_single_line_and_bounded() {
        assert_eq!(response_preview("hello\n  world"), "hello world");
        assert!(response_preview(&"가".repeat(300)).chars().count() <= 241);
    }

    #[test]
    fn vault_write_is_atomic_and_readable() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(VAULT_FILE);
        write_vault(&path, r#"{"version":1,"ciphertext":"test"}"#).unwrap();
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            r#"{"version":1,"ciphertext":"test"}"#
        );
    }

    #[test]
    fn call_audit_accepts_metadata_but_rejects_unknown_events() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(CALL_AUDIT_FILE);
        append_call_audit(
            &path,
            &json!({
                "event": "call_started",
                "callId": "call-1",
                "roomId": "room-1",
                "occurredAt": "2026-07-29T00:00:00Z"
            }),
        )
        .unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("call_started"));
        assert!(append_call_audit(
            &path,
            &json!({"event":"recording","callId":"x","roomId":"y","occurredAt":"z"})
        )
        .is_err());
    }

    #[test]
    fn call_audit_read_is_newest_first_and_clearable() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(CALL_AUDIT_FILE);
        for index in 1..=2 {
            append_call_audit(
                &path,
                &json!({
                    "event": "call_started",
                    "callId": format!("call-{index}"),
                    "roomId": "room-1",
                    "occurredAt": format!("2026-07-29T00:00:0{index}Z")
                }),
            )
            .unwrap();
        }
        let entries = read_call_audit_file(&path).unwrap();
        assert_eq!(entries[0]["callId"], "call-2");
        assert_eq!(entries[1]["callId"], "call-1");
        fs::remove_file(&path).unwrap();
        assert!(read_call_audit_file(&path).unwrap().is_empty());
    }
}
