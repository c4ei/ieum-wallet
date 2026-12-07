import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Wallet, formatEther, toQuantity } from "ethers";
import QRCode from "qrcode";
import { invoke } from "@tauri-apps/api/core";
import ieumOrbitLogo from "./assets/ieum-orbit-logo.png";
import { decryptVault, encryptVault, type VaultPayload } from "./vault";
import {
  APP_VERSION,
  CHAIN_ID,
  EXPECTED_GENESIS_HASH,
  REQUIRED_PROTOCOL_VERSION,
  createWallet,
  createSeedChallenge,
  formatAah,
  restoreFromMnemonic,
  restoreFromPrivateKey,
  unlockDelayMs,
  verifySeedChallenge,
  validateTransfer
} from "./wallet";
import { parseHexQuantity, rpcCall } from "./rpc";
import { resolveRecipient } from "./names";
import ServicesPanel, { type SentContract } from "./ServicesPanel";
import MyNodeCard, { NodeRewardPromo } from "./MyNodeCard";
import BackupPanel from "./BackupPanel";
import QuantumAccountPanel from "./QuantumAccountPanel";
import { isPqAddress, pqAccountFromMnemonic, pqEvmAddress, signLegacyTransfer, signPqEvmCall } from "./pq";
import { fetchFeeQuote, legacyTransferFee, pqEvmGas } from "./feeQuote";
import { CONTRACT_ACCOUNT_KEY, contractAccountAddress, loadContractAccount, primaryNameOf, type ContractAccount } from "./contractAccount";
import type { ContractTx } from "./services";
import {
  assertNoPendingTransaction,
  assertSignedNonceReady,
  assertSufficientBalance,
  nonceToSafeNumber,
  submissionErrorMessage
} from "./transactionSubmission";
import {
  createDevelopmentRewardStatus,
  formatRemaining,
  remainingRewardMs,
  type RewardStatus
} from "./rewards";
import {
  addFriend,
  createGroup,
  EMPTY_SOCIAL_BOOK,
  groupRecipients,
  loadSocialBook,
  saveSocialBook,
  setGroupRole,
  type SocialBook
} from "./social";
import {
  createRoomSecret,
  decryptCommunication,
  isTrustedCommunication,
  pollEncryptedChat,
  sendEncryptedChat,
  sendEncryptedSignal,
  type CallSignal,
  type ChatMessage,
  type ChatScope
} from "./communication";
import { mediaConstraints, parseIceServers, stopMedia, type CallAuditEvent } from "./video";
import {
  EMPTY_PROFILE,
  loadProfile,
  saveProfile,
  type UserProfile
} from "./profile";
import {
  createDepositSession,
  executeSwap,
  getSwapStatus,
  quoteIsExpired,
  requestQuote,
  USDT_NETWORKS,
  validateUsdtAmount,
  withdrawAah,
  type DepositSession,
  type SwapProgress,
  type SwapQuote,
  type UsdtNetwork
} from "./exchange";
import {
  loadTransferHistory,
  pageCount,
  reconcilePendingTransfers,
  removeTransfer,
  saveTransfer,
  storeTransferHistory,
  transferPage,
  transferStatusLabel,
  updateTransferStatus,
  type TransferHistoryItem
} from "./transferHistory";
import { waitForTransactionConfirmation } from "./transactionConfirmation";
import { directionLabel, normalizeAddressHistory, type AddressHistoryItem } from "./addressHistory";
import { getLanguage, installI18n, setLanguage, type Language } from "./i18n";
import {
  assertSignedTransactionMatches,
  createOfflineUnsignedTransaction,
  reviewSignedTransaction,
  type OfflineUnsignedTransaction,
  type SignedTransactionReview
} from "./offlineTransaction";

type Screen = "home" | "create" | "restore";
type Tab = "wallet" | "services" | "grow" | "exchange" | "reward" | "social" | "chat" | "site" | "profile";

// 준비 중인 기능은 코드와 테스트를 유지하되 운영 UI에서는 노출하지 않는다.
// 추후 빌드 환경변수를 true로 설정하면 다시 표시할 수 있다.
const showUsdtExchange = import.meta.env.VITE_SHOW_USDT_EXCHANGE === "true";
const showAdRewards = import.meta.env.VITE_SHOW_AD_REWARDS === "true";

interface NetworkStatus {
  nodeVersion: string;
  protocolVersion: string;
  peers: number;
  syncProgress: number;
  finalizedHeight: number;
  recoveryActive: boolean;
  readyForTransactions: boolean;
}

function confirmationMessage(status: "pending" | "delayed" | "confirmed" | "failed" | "not_found" | "dropped"): string {
  switch (status) {
    case "confirmed": return "거래가 블록에 정상 확정되었습니다.";
    case "failed": return "거래가 블록에 포함됐지만 실행에 실패했습니다.";
    case "not_found": return "제출한 거래를 체인에서 확인하지 못했습니다. 같은 거래를 다시 보내기 전에 네트워크 상태를 확인하세요.";
    case "dropped": return "거래가 한때 보였지만 현재 모든 조회에서 사라졌습니다. 거래 내역의 ‘같은 거래 재전송’을 눌러 안전하게 다시 전파할 수 있습니다.";
    case "delayed": return "거래가 네트워크에 있지만 확정이 지연되고 있습니다. 새 거래를 만들지 말고 상태를 다시 확인해 주세요.";
    default: return "거래가 노드에 있으며 블록 확정을 기다리고 있습니다.";
  }
}

interface WalletUpdateStatus {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
}


// 이음 탐색기(iem.aah.name)의 사용자 페이지. Rust 쪽 open_ieum_page 허용 목록과 같아야 합니다.
const IEUM_PAGES = [
  { id: "learn", label: "배우기", hint: "퀘스트로 이음 익히기" },
  { id: "checkin", label: "출석 체크", hint: "매일 노드 담보 모으기" },
  { id: "names", label: ".ieum 이름", hint: "긴 주소 대신 이름" },
  { id: "transparency", label: "투명성", hint: "보상 재원과 돈의 흐름" },
  { id: "proof", label: "파일 공증", hint: "파일이 그때 있었다는 증명" },
  { id: "escrow", label: "안전거래", hint: "받고 나서 구매확정" },
  { id: "dev", label: "개발 놀이터", hint: "브라우저에서 Solidity" }
] as const;

export default function App() {
  const [language] = useState<Language>(getLanguage);
  const [screen, setScreen] = useState<Screen>("home");
  const [vault, setVault] = useState<VaultPayload | null>(null);
  const [hasVault, setHasVault] = useState(false);
  const [password, setPassword] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const defaultRpcUrl = import.meta.env.VITE_DEFAULT_RPC_URL || "https://irpc.aah.name";
  const managerUrl = import.meta.env.VITE_MANAGER_URL || "https://iem.aah.name";
  const walletEdition = import.meta.env.VITE_WALLET_EDITION || "light";
  const [communicationEnabled, setCommunicationEnabled] = useState(
    localStorage.getItem("ieum-communication-enabled") === "true"
  );
  const [rpcUrl, setRpcUrl] = useState(defaultRpcUrl);
  const [balance, setBalance] = useState<bigint>(0n);
  const [networkOk, setNetworkOk] = useState(false);
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [seed, setSeed] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [backupChallenge, setBackupChallenge] = useState<number[]>([]);
  const [backupAnswers, setBackupAnswers] = useState(["", "", ""]);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [transferHistory, setTransferHistory] = useState<TransferHistoryItem[]>([]);
  const [transferPageNumber, setTransferPageNumber] = useState(1);
  const [addressHistory, setAddressHistory] = useState<AddressHistoryItem[]>([]);
  const [addressHistoryError, setAddressHistoryError] = useState("");
  const [addressHistoryPage, setAddressHistoryPage] = useState(1);
  const [showNetworkSettings, setShowNetworkSettings] = useState(false);
  const [backupWarningAccepted, setBackupWarningAccepted] = useState(false);
  const [showBackupSecret, setShowBackupSecret] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<WalletUpdateStatus>({
    currentVersion: APP_VERSION,
    latestVersion: "",
    updateAvailable: false
  });
  const [updateBusy, setUpdateBusy] = useState(false);
  const [qr, setQr] = useState("");
  const [tab, setTab] = useState<Tab>("wallet");
  const [rewardStatus, setRewardStatus] = useState<RewardStatus>(() =>
    createDevelopmentRewardStatus()
  );
  const [socialBook, setSocialBook] = useState<SocialBook>(EMPTY_SOCIAL_BOOK);
  const [friendName, setFriendName] = useState("");
  const [friendAddress, setFriendAddress] = useState("");
  const [friendPeerId, setFriendPeerId] = useState("");
  const [groupName, setGroupName] = useState("");
  const [selectedFriendIds, setSelectedFriendIds] = useState<string[]>([]);
  const [groupId, setGroupId] = useState("");
  const [groupAmount, setGroupAmount] = useState("");
  const [profile, setProfile] = useState<UserProfile>(EMPTY_PROFILE);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [pendingTransfer, setPendingTransfer] = useState<{ to: string; amount: string; name?: string } | null>(null);
  const [myName, setMyName] = useState<string | null>(null);
  const sendInFlightRef = useRef(false);
  const [offlineUnsigned, setOfflineUnsigned] = useState<OfflineUnsignedTransaction | null>(null);
  const [offlineJson, setOfflineJson] = useState("");
  const [offlineQr, setOfflineQr] = useState("");
  const [signedRaw, setSignedRaw] = useState("");
  const [signedReview, setSignedReview] = useState<SignedTransactionReview | null>(null);
  const [usdtNetwork, setUsdtNetwork] = useState<UsdtNetwork>("TRON");
  const [deposit, setDeposit] = useState<DepositSession | null>(null);
  const [depositQr, setDepositQr] = useState("");
  const [swapProgress, setSwapProgress] = useState<SwapProgress | null>(null);
  const [usdtAmount, setUsdtAmount] = useState("");
  const [swapQuote, setSwapQuote] = useState<SwapQuote | null>(null);
  const [chatScope, setChatScope] = useState<ChatScope>("direct");
  const [chatTargetId, setChatTargetId] = useState("");
  const [chatSecret, setChatSecret] = useState("");
  const [chatText, setChatText] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [iceServersJson, setIceServersJson] = useState(
    localStorage.getItem("ieum-ice-servers") ?? '[{"urls":"stun:stun.ieum.aah.name:3478"}]'
  );
  const [callState, setCallState] = useState<"idle" | "calling" | "connected">("idle");
  const [incomingCall, setIncomingCall] = useState<CallSignal | null>(null);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [autoLockMinutes, setAutoLockMinutes] = useState(
    Number(localStorage.getItem("ieum-auto-lock-minutes") ?? "5")
  );
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [resetAddress, setResetAddress] = useState("");
  const unlockFailuresRef = useRef(0);
  const unlockBlockedUntilRef = useRef(0);
  const [auditEntries, setAuditEntries] = useState<CallAuditEvent[]>([]);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const callIdRef = useRef("");
  const callRoomRef = useRef("");
  const callRecipientsRef = useRef<ReturnType<typeof groupRecipients>>([]);
  const autoRefreshAddressRef = useRef("");

  const wallet = useMemo(() => (vault ? new Wallet(vault.privateKey) : null), [vault]);
  const pqAccount = useMemo(() => (vault?.mnemonic ? pqAccountFromMnemonic(vault.mnemonic) : null), [vault?.mnemonic]);
  const pqEvmAlias = useMemo(() => (pqAccount ? pqEvmAddress(pqAccount.address) : ""), [pqAccount?.address]);
  const [pqEvmActive, setPqEvmActive] = useState(false);
  const [contractAccount, setContractAccount] = useState<ContractAccount>(loadContractAccount);
  // v11(pq-evm)부터 이름·안전거래·공증 계약은 ieum1 계정(계약 안 주소 = pqEvmAlias)으로 호출합니다.
  const usePqContracts = contractAccount === "pq" && !!pqAccount && pqEvmActive;
  const contractAddress = contractAccountAddress(usePqContracts, pqEvmAlias, vault?.address ?? "");

  // 이름 계약 조회는 지갑이 검증한 같은 RPC 의 eth_call 만 씁니다(거래·서명 없음).
  const namesCall = (to: string, data: string) => rpcCall<string>(rpcUrl, "eth_call", [{ to, data }, "latest"]);

  useEffect(() => {
    if (!vault?.address || !networkOk) { setMyName(null); return; }
    let alive = true;
    void primaryNameOf([pqEvmAlias, vault.address], namesCall).then((name) => { if (alive) setMyName(name); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault?.address, pqEvmAlias, rpcUrl, networkOk]);

  useEffect(() => {
    return installI18n(language);
  }, [language]);

  useEffect(() => {
    invoke<boolean>("vault_exists").then(setHasVault).catch(() => setHasVault(false));
    const savedRpc = localStorage.getItem("aah-rpc-url");
    if (savedRpc) setRpcUrl(savedRpc);
    void checkUpdate(false);
  }, []);

  async function checkUpdate(showResult = true) {
    setUpdateBusy(true);
    try {
      const status = await invoke<WalletUpdateStatus>("check_wallet_update");
      setUpdateStatus(status);
      if (showResult) {
        setMessage(status.updateAvailable
          ? `새 버전 v${status.latestVersion}을 설치할 수 있습니다.`
          : "현재 최신 버전을 사용하고 있습니다.");
      }
    } catch (error) {
      if (showResult) setMessage(String(error));
    } finally {
      setUpdateBusy(false);
    }
  }

  async function installUpdate() {
    setUpdateBusy(true);
    setMessage("업데이트를 내려받아 설치하고 있습니다. 앱이 자동으로 다시 시작됩니다.");
    try {
      await invoke("install_wallet_update");
    } catch (error) {
      setMessage(String(error));
      setUpdateBusy(false);
    }
  }

  useEffect(() => {
    if (vault) {
      QRCode.toDataURL(vault.address, { width: 220, margin: 1 }).then(setQr);
      loadSocialBook(vault.address, vault.privateKey)
        .then(setSocialBook)
        .catch(() => {
          setSocialBook(EMPTY_SOCIAL_BOOK);
          setMessage("암호화 주소록을 열지 못했습니다. 지갑을 다시 잠갔다가 열어 주세요.");
        });
      const last = localStorage.getItem(`aah-reward-${vault.address.toLowerCase()}`) ?? undefined;
      setRewardStatus(createDevelopmentRewardStatus(last));
      const savedProfile = loadProfile(vault.address);
      setProfile(savedProfile);
      setShowOnboarding(!savedProfile.onboardingDone);
      setTransferHistory(loadTransferHistory(vault.address));
      setTransferPageNumber(1);
    }
  }, [vault]);

  useEffect(() => {
    if (!vault || walletEdition !== "light" || autoRefreshAddressRef.current === vault.address) return;
    autoRefreshAddressRef.current = vault.address;
    void refresh();
  }, [vault, walletEdition]);

  useEffect(() => {
    if (!vault) return;
    let timer = 0;
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(lock, autoLockMinutes * 60_000);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") lock();
      else reset();
    };
    const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "touchstart"];
    events.forEach((event) => window.addEventListener(event, reset, { passive: true }));
    document.addEventListener("visibilitychange", onVisibility);
    reset();
    return () => {
      window.clearTimeout(timer);
      events.forEach((event) => window.removeEventListener(event, reset));
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [autoLockMinutes, vault]);

  useEffect(() => {
    if (!deposit?.depositAddress) {
      setDepositQr("");
      return;
    }
    QRCode.toDataURL(deposit.depositAddress, { width: 220, margin: 1 }).then(setDepositQr);
  }, [deposit]);

  useEffect(() => {
    if (!vault || !communicationEnabled || !chatSecret || tab !== "chat") return;
    let stopped = false;
    const poll = async () => {
      try {
        const envelopes = await pollEncryptedChat(rpcUrl);
        for (const envelope of envelopes) {
          try {
            const received = await decryptCommunication(envelope.encrypted_payload_hex, chatSecret);
            const trustedFriends = chatScope === "direct"
              ? socialBook.friends.filter((friend) => friend.id === chatTargetId)
              : groupRecipients(socialBook, chatTargetId);
            if (!isTrustedCommunication(envelope, received, trustedFriends)) continue;
            if (received.packetType === "call_signal") {
              await handleCallSignal(received);
              continue;
            }
            if (!stopped) {
              setChatMessages((current) =>
                current.some((item) => item.id === received.id) ? current : [...current, received]
              );
            }
          } catch {
            // 다른 방의 암호문은 현재 방 키로 열리지 않으므로 조용히 건너뜁니다.
          }
        }
      } catch {
        // 노드가 아직 실행되지 않은 동안에도 지갑의 다른 기능은 계속 사용합니다.
      }
    };
    void poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [chatScope, chatSecret, chatTargetId, communicationEnabled, rpcUrl, socialBook, tab, vault]);

  async function auditCall(event: CallAuditEvent) {
    try {
      await invoke("write_call_audit", { event });
    } catch {
      // 감사 파일 실패가 미디어 보호나 통화 종료를 방해하지 않게 합니다.
    }
  }

  function selectedCallContext() {
    if (!vault || chatScope !== "direct") throw new Error("화상통화는 현재 1:1 친구 통화만 지원합니다.");
    const recipients = socialBook.friends.filter((friend) => friend.id === chatTargetId);
    if (recipients.length !== 1) throw new Error("통화할 친구를 선택해 주세요.");
    if (chatSecret.length !== 64) throw new Error("확인된 64자리 채팅방 보안 키가 필요합니다.");
    return {
      recipients,
      roomId: [vault.address.toLowerCase(), recipients[0].address.toLowerCase()].sort().join(":")
    };
  }

  async function createPeer(callId: string, roomId: string, recipients: ReturnType<typeof groupRecipients>) {
    const peer = new RTCPeerConnection({ iceServers: parseIceServers(iceServersJson) });
    peerRef.current = peer;
    callIdRef.current = callId;
    callRoomRef.current = roomId;
    callRecipientsRef.current = recipients;
    peer.ontrack = (event) => {
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = event.streams[0];
    };
    peer.onicecandidate = (event) => {
      if (!event.candidate) return;
      void sendEncryptedSignal(rpcUrl, recipients, {
        packetType: "call_signal",
        id: crypto.randomUUID(),
        roomId,
        senderAddress: vault?.address ?? "",
        callId,
        signalType: "ice",
        candidate: event.candidate.toJSON(),
        sentAt: new Date().toISOString()
      }, chatSecret);
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "connected") {
        setCallState("connected");
        void auditCall({ event: "connected", callId, roomId, occurredAt: new Date().toISOString() });
      }
      if (peer.connectionState === "failed") void finishCall("call_failed", false);
    };
    return peer;
  }

  async function requestMedia(callId: string, roomId: string) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(mediaConstraints(cameraEnabled));
      localStreamRef.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      await auditCall({ event: "permission_granted", callId, roomId, occurredAt: new Date().toISOString() });
      return stream;
    } catch (error) {
      await auditCall({ event: "permission_denied", callId, roomId, occurredAt: new Date().toISOString(), detail: String(error).slice(0, 160) });
      throw new Error("카메라·마이크 권한이 필요합니다. 운영체제와 앱 권한 설정을 확인해 주세요.");
    }
  }

  async function startCall() {
    try {
      if (!communicationEnabled) throw new Error("채팅 화면에서 통신 수신을 먼저 켜 주세요.");
      const { recipients, roomId } = selectedCallContext();
      localStorage.setItem("ieum-ice-servers", iceServersJson);
      const callId = crypto.randomUUID();
      const stream = await requestMedia(callId, roomId);
      const peer = await createPeer(callId, roomId, recipients);
      stream.getTracks().forEach((track) => peer.addTrack(track, stream));
      await peer.setLocalDescription(await peer.createOffer());
      await sendEncryptedSignal(rpcUrl, recipients, {
        packetType: "call_signal", id: crypto.randomUUID(), roomId,
        senderAddress: vault?.address ?? "", callId, signalType: "offer",
        description: peer.localDescription ?? undefined, sentAt: new Date().toISOString()
      }, chatSecret);
      setCallState("calling");
      await auditCall({ event: "call_started", callId, roomId, occurredAt: new Date().toISOString() });
    } catch (error) {
      setMessage(String(error));
      await finishCall("call_failed", false);
    }
  }

  async function handleCallSignal(signal: CallSignal) {
    if (!vault || signal.senderAddress.toLowerCase() === vault.address.toLowerCase()) return;
    if (signal.signalType === "hangup") {
      await finishCall("call_ended", false);
      return;
    }
    const { recipients, roomId } = selectedCallContext();
    if (signal.roomId !== roomId) return;
    let peer = peerRef.current;
    if (signal.signalType === "offer") {
      if (callState === "idle") setIncomingCall(signal);
    } else if (signal.signalType === "answer" && peer && signal.description) {
      await peer.setRemoteDescription(signal.description);
    } else if (signal.signalType === "ice" && peer && signal.candidate) {
      await peer.addIceCandidate(signal.candidate);
    }
  }

  async function acceptCall() {
    if (!communicationEnabled) {
      setMessage("채팅 화면에서 통신 수신을 먼저 켜 주세요.");
      setIncomingCall(null);
      return;
    }
    if (!incomingCall || !vault) return;
    try {
      const signal = incomingCall;
      const { recipients, roomId } = selectedCallContext();
      const stream = await requestMedia(signal.callId, roomId);
      const peer = await createPeer(signal.callId, roomId, recipients);
      stream.getTracks().forEach((track) => peer.addTrack(track, stream));
      await peer.setRemoteDescription(signal.description!);
      await peer.setLocalDescription(await peer.createAnswer());
      await sendEncryptedSignal(rpcUrl, recipients, {
        packetType: "call_signal", id: crypto.randomUUID(), roomId,
        senderAddress: vault.address, callId: signal.callId, signalType: "answer",
        description: peer.localDescription ?? undefined, sentAt: new Date().toISOString()
      }, chatSecret);
      setIncomingCall(null);
      setCallState("calling");
      await auditCall({ event: "call_started", callId: signal.callId, roomId, occurredAt: new Date().toISOString() });
    } catch (error) {
      setMessage(String(error));
      setIncomingCall(null);
      await finishCall("call_failed", false);
    }
  }

  async function finishCall(event: CallAuditEvent["event"] = "call_ended", notify = true) {
    const callId = callIdRef.current;
    const roomId = callRoomRef.current;
    if (notify && callId && callRecipientsRef.current.length) {
      await sendEncryptedSignal(rpcUrl, callRecipientsRef.current, {
        packetType: "call_signal", id: crypto.randomUUID(), roomId,
        senderAddress: vault?.address ?? "", callId, signalType: "hangup",
        sentAt: new Date().toISOString()
      }, chatSecret).catch(() => undefined);
    }
    if (peerRef.current) {
      peerRef.current.onconnectionstatechange = null;
      peerRef.current.close();
    }
    peerRef.current = null;
    stopMedia(localStreamRef.current);
    localStreamRef.current = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setCallState("idle");
    setIncomingCall(null);
    if (callId && roomId) await auditCall({ event, callId, roomId, occurredAt: new Date().toISOString() });
    callIdRef.current = "";
  }

  async function saveWallet(created: { privateKey: string; address: string }, mnemonic: string) {
    if (!backupConfirmed && mnemonic) throw new Error("SEED 백업 확인에 체크해 주세요.");
    if (mnemonic && !verifySeedChallenge(mnemonic.trim().split(/\s+/), backupChallenge, backupAnswers)) {
      throw new Error("SEED 확인 단어가 일치하지 않습니다. 기록한 단어를 다시 확인해 주세요.");
    }
    const payload: VaultPayload = {
      privateKey: created.privateKey,
      address: created.address,
      createdAt: new Date().toISOString(),
      ...(mnemonic ? { mnemonic } : {})
    };
    const encrypted = await encryptVault(payload, password);
    await invoke("save_vault", { contents: encrypted });
    setVault(payload);
    setHasVault(true);
    setPrivateKey("");
    setSeed("");
    setBackupChallenge([]);
    setBackupAnswers(["", "", ""]);
    setBackupConfirmed(false);
    setMessage("지갑을 암호화하여 저장했습니다.");
    setScreen("home");
  }

  async function generate() {
    try {
      setMessage("");
      const created = createWallet();
      setSeed(created.mnemonic);
      setPrivateKey(created.privateKey);
      setBackupChallenge(createSeedChallenge(created.mnemonic.split(" ")));
      setBackupAnswers(["", "", ""]);
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function restore(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy(true);
      const restored = seed.trim()
        ? restoreFromMnemonic(seed)
        : restoreFromPrivateKey(privateKey);
      if (seed.trim() && backupChallenge.length === 0) {
        setBackupChallenge(createSeedChallenge(seed.trim().toLowerCase().split(/\s+/)));
        throw new Error("SEED 백업 확인 단어를 입력한 뒤 다시 복원해 주세요.");
      }
      await saveWallet(restored, seed.trim());
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function unlock(event: FormEvent) {
    event.preventDefault();
    const remaining = unlockBlockedUntilRef.current - Date.now();
    if (remaining > 0) {
      setMessage(`잠금 해제 실패가 반복되었습니다. ${Math.ceil(remaining / 1000)}초 후 다시 시도해 주세요.`);
      return;
    }
    try {
      const raw = await invoke<string>("load_vault");
      setVault(await decryptVault(raw, password));
      unlockFailuresRef.current = 0;
      unlockBlockedUntilRef.current = 0;
      setPassword("");
      setMessage("지갑 잠금을 해제했습니다.");
    } catch (error) {
      unlockFailuresRef.current += 1;
      const delay = unlockDelayMs(unlockFailuresRef.current);
      unlockBlockedUntilRef.current = Date.now() + delay;
      setMessage(`${String(error)} ${delay / 1000}초 후 다시 시도할 수 있습니다.`);
    }
  }

  async function exportEncryptedVault() {
    const raw = await invoke<string>("load_vault");
    const blob = new Blob([raw], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const fileName = `IEUM-${vault?.address.slice(0, 10) ?? "wallet"}.aahvault`;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
    setMessage(`${fileName} 파일을 저장했습니다. 보통 PC의 ‘다운로드’ 폴더에 있습니다. 브라우저 다운로드 목록에서도 위치를 열 수 있습니다.`);
  }

  async function importEncryptedVault(file: File) {
    try {
      if (!importPassword) throw new Error("가져올 금고의 비밀번호를 먼저 입력해 주세요.");
      const raw = await file.text();
      if (raw.length > 128 * 1024) throw new Error("금고 파일 크기가 비정상적으로 큽니다.");
      const imported = await decryptVault(raw, importPassword);
      if (hasVault && !window.confirm(`현재 지갑을 ${imported.address} 지갑으로 교체할까요? 기존 지갑 백업을 먼저 확인하세요.`)) return;
      await invoke("save_vault", { contents: raw });
      setVault(imported);
      setHasVault(true);
      setImportPassword("");
      setMessage("암호화 금고의 비밀번호와 주소를 확인하고 가져왔습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function changeWalletPassword(event: FormEvent) {
    event.preventDefault();
    if (!vault) return;
    try {
      const raw = await invoke<string>("load_vault");
      const verified = await decryptVault(raw, currentPassword);
      if (verified.address.toLowerCase() !== vault.address.toLowerCase()) throw new Error("현재 지갑 확인에 실패했습니다.");
      const encrypted = await encryptVault(vault, newPassword);
      await invoke("save_vault", { contents: encrypted });
      setCurrentPassword("");
      setNewPassword("");
      setMessage("지갑 비밀번호를 변경했습니다. 기존에 내보낸 금고 파일의 비밀번호는 바뀌지 않습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function resetWallet() {
    if (!vault) return;
    try {
      if (resetAddress.trim().toLowerCase() !== vault.address.toLowerCase()) throw new Error("현재 지갑 주소가 일치하지 않습니다.");
      const raw = await invoke<string>("load_vault");
      await decryptVault(raw, currentPassword);
      if (!window.confirm("이 기기의 지갑 금고를 삭제합니다. SEED·개인키 또는 내보낸 금고 파일이 없으면 복구할 수 없습니다. 계속할까요?")) return;
      await invoke("delete_vault");
      setCurrentPassword("");
      setResetAddress("");
      setHasVault(false);
      lock();
      setMessage("이 기기의 지갑 금고를 초기화했습니다. 온체인 자산은 삭제되지 않습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function refresh() {
    if (!vault) return;
    try {
      setBusy(true);
      const fallbackRpcUrls=(import.meta.env.VITE_FALLBACK_RPC_URLS || "https://irpc.aah.name").split(",").map((value:string)=>value.trim()).filter(Boolean);
      const candidates=[...new Set([rpcUrl,...fallbackRpcUrls])];
      let activeRpcUrl="";
      let selectedIdentity: { chainId: number; genesisHash: string; protocolVersion: string } | null=null;
      let selectedHeight=-1;
      const failures:string[]=[];
      for (const candidate of candidates) {
        try {
          const [chainId,nodeIdentity,finalizedTip]=await Promise.all([
            rpcCall<string>(candidate,"eth_chainId",[]),
            rpcCall<{ chainId: number; genesisHash: string; protocolVersion: string }>(candidate,"ieum_networkIdentity",[]),
            rpcCall<{ height: number }>(candidate,"ieum_finalizedBlock",[])
          ]);
          if (Number(parseHexQuantity(chainId)) !== CHAIN_ID || nodeIdentity.chainId !== CHAIN_ID || nodeIdentity.genesisHash.toLowerCase() !== EXPECTED_GENESIS_HASH) throw new Error("운영망 신원 불일치");
          if (finalizedTip.height > selectedHeight) {
            activeRpcUrl=candidate; selectedIdentity=nodeIdentity; selectedHeight=finalizedTip.height;
          }
        } catch (error) { failures.push(`${candidate}: ${String(error)}`); }
      }
      if (!activeRpcUrl || !selectedIdentity) throw new Error(`호환되는 IEUM RPC가 없습니다. ${failures.join(" / ")}`);
      const [identity, protocol, node, sync, finalized, recovery] = await Promise.all([
        Promise.resolve(selectedIdentity),
        rpcCall<{ nodeVersion: string; protocolVersion: string; minimumCompatibleProtocolVersion: string }>(activeRpcUrl, "ieum_protocolVersion", []),
        rpcCall<{ peers: number }>(activeRpcUrl, "ieum_nodeStatus", []),
        rpcCall<{ progressPercent: number; readyForTransactions: boolean }>(activeRpcUrl, "ieum_syncStatus", []),
        rpcCall<{ height: number }>(activeRpcUrl, "ieum_finalizedBlock", []),
        rpcCall<{ active: boolean }>(activeRpcUrl, "ieum_recoveryStatus", [])
      ]);
      if (identity.chainId !== CHAIN_ID || identity.genesisHash.toLowerCase() !== EXPECTED_GENESIS_HASH) {
        throw new Error("IEUM 운영망 제네시스와 일치하지 않는 노드입니다.");
      }
      if (
        Number(protocol.protocolVersion) < REQUIRED_PROTOCOL_VERSION ||
        REQUIRED_PROTOCOL_VERSION < Number(protocol.minimumCompatibleProtocolVersion)
      ) {
        throw new Error("노드 프로토콜 버전이 월렛과 호환되지 않습니다.");
      }
      if (!sync.readyForTransactions) {
        throw new Error(`노드 동기화 중입니다 (${sync.progressPercent.toFixed(1)}%). 송금은 동기화 후 가능합니다.`);
      }
      const value = await rpcCall<string>(activeRpcUrl, "eth_getBalance", [vault.address, "latest"]);
      setBalance(parseHexQuantity(value));
      if (pqAccount) {
        const pqInfo = await rpcCall<{ pqEvmActive?: boolean }>(activeRpcUrl, "ieum_pqEvmAddress", [pqAccount.address]).catch(() => null);
        setPqEvmActive(!!pqInfo?.pqEvmActive);
      } else setPqEvmActive(false);
      const reconciledHistory = await reconcilePendingTransfers(
        loadTransferHistory(vault.address),
        async hash => {
          const [transaction, receipt] = await Promise.all([
            rpcCall<unknown | null>(activeRpcUrl, "eth_getTransactionByHash", [hash]),
            rpcCall<{ status?: string } | null>(activeRpcUrl, "eth_getTransactionReceipt", [hash])
          ]);
          return { transaction, receipt };
        }
      );
      setTransferHistory(storeTransferHistory(vault.address, reconciledHistory));
      try {
        const history = await invoke<{ transactions?: Array<Record<string, unknown>> }>("manager_address_history", {
          managerUrl,
          address: vault.address,
          limit: 100
        });
        setAddressHistory(normalizeAddressHistory(vault.address, Array.isArray(history.transactions) ? history.transactions : []));
        setAddressHistoryError("");
      } catch (error) {
        setAddressHistoryError(`온체인 거래내역을 불러오지 못했습니다: ${String(error)}`);
      }
      setNetworkStatus({
        nodeVersion: protocol.nodeVersion,
        protocolVersion: identity.protocolVersion,
        peers: node.peers,
        syncProgress: sync.progressPercent,
        finalizedHeight: finalized.height,
        recoveryActive: recovery.active,
        readyForTransactions: sync.readyForTransactions
      });
      setNetworkOk(true);
      setRpcUrl(activeRpcUrl);
      localStorage.setItem("aah-rpc-url", activeRpcUrl);
      setMessage("잔액을 새로 확인했습니다.");
    } catch (error) {
      setNetworkOk(false);
      setNetworkStatus(null);
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function requestSend(event: FormEvent) {
    event.preventDefault();
    try {
      const recipient = await resolveRecipient(to, namesCall);
      validateTransfer(recipient.address, amount);
      setPendingTransfer({ to: recipient.address, name: recipient.name, amount: amount.trim() });
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function confirmTransaction(hash: string) {
    return waitForTransactionConfirmation(async () => {
      const [transaction, receipt] = await Promise.all([
        rpcCall<unknown | null>(rpcUrl, "eth_getTransactionByHash", [hash]),
        rpcCall<{ status?: string } | null>(rpcUrl, "eth_getTransactionReceipt", [hash])
      ]);
      return { transaction, receipt };
    });
  }

  async function send() {
    if (!wallet || !vault) return;
    if (sendInFlightRef.current) {
      setMessage("거래를 이미 제출하고 있습니다. 버튼을 다시 누르지 마세요.");
      return;
    }
    sendInFlightRef.current = true;
    try {
      if (!networkOk || !networkStatus?.readyForTransactions || networkStatus.recoveryActive) {
        throw new Error("노드가 송금 가능한 정상 상태인지 먼저 새로고침으로 확인해 주세요.");
      }
      setBusy(true);
      const recipient = pendingTransfer?.to ?? to.trim();
      const transferAmount = pendingTransfer?.amount ?? amount;
      const value = validateTransfer(recipient, transferAmount);
      assertSufficientBalance(balance, value);
      const [latestNonceHex, pendingNonceHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "pending"])
      ]);
      const latestNonce = parseHexQuantity(latestNonceHex);
      const pendingNonce = parseHexQuantity(pendingNonceHex);
      assertNoPendingTransaction(latestNonce, pendingNonce);
      if (isPqAddress(recipient)) {
        // Ethereum 거래는 20바이트 주소만 담을 수 있어 ieum1 수신은 IEUM 네이티브 서명 거래로 보냅니다.
        const fee = legacyTransferFee(await fetchFeeQuote(rpcUrl, vault.address));
        assertSufficientBalance(balance, value, 1, fee);
        const native = signLegacyTransfer(vault.privateKey, vault.address, recipient, value, pendingNonce, fee);
        const nativeHash = await rpcCall<string>(rpcUrl, "ieum_sendSignedTransaction", [native]);
        setTxHash(nativeHash);
        setTransferHistory(saveTransfer(vault.address, {
          hash: nativeHash, to: recipient, amount: transferAmount, sentAt: new Date().toISOString(), status: "pending", nonce: pendingNonce.toString()
        }));
        setAmount("");
        setTo("");
        setMessage("거래를 노드에 제출했습니다. 블록 확정을 확인하고 있습니다.");
        await refresh();
        const nativeStatus = await confirmTransaction(nativeHash);
        setTransferHistory(updateTransferStatus(vault.address, nativeHash, nativeStatus));
        setMessage(confirmationMessage(nativeStatus));
        return;
      }
      // ieum-chain v0.6.3이 지원하는 EIP-155 legacy(type-0) 거래를 로컬 서명합니다.
      const raw = await wallet.signTransaction({
        type: 0,
        chainId: CHAIN_ID,
        nonce: nonceToSafeNumber(pendingNonce),
        to: recipient,
        value,
        gasLimit: 21_000n,
        gasPrice: 1n
      });
      const hash = await rpcCall<string>(rpcUrl, "eth_sendRawTransaction", [raw]);
      setTxHash(hash);
      setTransferHistory(saveTransfer(vault.address, {
        hash,
        to: recipient,
        amount: transferAmount,
        sentAt: new Date().toISOString(),
        status: "pending",
        rawTransaction: raw,
        nonce: pendingNonce.toString()
      }));
      setTransferPageNumber(1);
      setAmount("");
      setTo("");
      setMessage("거래를 노드에 제출했습니다. 아직 완료가 아니며 블록 확정을 확인하고 있습니다.");
      await refresh();
      const status = await confirmTransaction(hash);
      setTransferHistory(updateTransferStatus(vault.address, hash, status));
      setMessage(confirmationMessage(status));
    } catch (error) {
      setMessage(submissionErrorMessage(error));
    } finally {
      setBusy(false);
      setPendingTransfer(null);
      sendInFlightRef.current = false;
    }
  }

  // 이음 서비스(공증·안전거래) 계약 거래. 송금과 같은 nonce·중복 제출·확정 확인 규칙을 따릅니다.
  async function sendContract(tx: ContractTx, label: string, options: { legacy?: boolean } = {}): Promise<SentContract> {
    if (!wallet || !vault) throw new Error("지갑 잠금을 먼저 해제해 주세요.");
    if (usePqContracts && !options.legacy) return sendPqContract(tx, label);
    if (sendInFlightRef.current) throw new Error("거래를 이미 제출하고 있습니다. 버튼을 다시 누르지 마세요.");
    sendInFlightRef.current = true;
    try {
      if (!networkOk || !networkStatus?.readyForTransactions || networkStatus.recoveryActive) {
        throw new Error("노드가 거래 가능한 정상 상태인지 지갑 탭에서 새로고침으로 먼저 확인해 주세요.");
      }
      setBusy(true);
      const [latestNonceHex, pendingNonceHex, balanceHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "pending"]),
        rpcCall<string>(rpcUrl, "eth_getBalance", [vault.address, "latest"])
      ]);
      const latestNonce = parseHexQuantity(latestNonceHex);
      const pendingNonce = parseHexQuantity(pendingNonceHex);
      assertNoPendingTransaction(latestNonce, pendingNonce);
      // 실행 전 시뮬레이션으로 계약 오류(권한·상태)를 미리 막고, 가스는 여유를 둡니다.
      const estimate = parseHexQuantity(await rpcCall<string>(rpcUrl, "eth_estimateGas", [
        { from: vault.address, to: tx.to, data: tx.data, value: toQuantity(tx.value) }
      ]));
      const gasLimit = (estimate * 12n) / 10n + 10_000n;
      assertSufficientBalance(parseHexQuantity(balanceHex), tx.value, 1, gasLimit);
      const raw = await wallet.signTransaction({
        type: 0,
        chainId: CHAIN_ID,
        nonce: nonceToSafeNumber(pendingNonce),
        to: tx.to,
        data: tx.data,
        value: tx.value,
        gasLimit,
        gasPrice: 1n
      });
      const hash = await rpcCall<string>(rpcUrl, "eth_sendRawTransaction", [raw]);
      setTransferHistory(saveTransfer(vault.address, {
        hash,
        to: tx.to,
        amount: formatEther(tx.value),
        sentAt: new Date().toISOString(),
        status: "pending",
        rawTransaction: raw,
        nonce: pendingNonce.toString()
      }));
      setMessage(`${label} 거래를 제출했습니다. 블록 확정을 확인하고 있습니다.`);
      const status = await confirmTransaction(hash);
      setTransferHistory(updateTransferStatus(vault.address, hash, status));
      if (status !== "confirmed") throw new Error(confirmationMessage(status));
      const receipt = await rpcCall<{ status?: string; logs?: { address: string; topics: string[] }[] }>(rpcUrl, "eth_getTransactionReceipt", [hash]);
      setBalance(parseHexQuantity(await rpcCall<string>(rpcUrl, "eth_getBalance", [vault.address, "latest"])));
      setMessage(`${label}: ${confirmationMessage(status)}`);
      return { hash, logs: receipt?.logs ?? [] };
    } catch (error) {
      const friendly = submissionErrorMessage(error);
      throw friendly === String(error) ? error : new Error(friendly);
    } finally {
      setBusy(false);
      sendInFlightRef.current = false;
    }
  }

  // ieum1 계정의 계약 호출(PqEvm). ML-DSA 서명은 이 기기에서만 하고 ieum_sendSignedTransaction 으로 제출합니다.
  // 수수료·value 는 ieum1 잔액과 계약 안 주소(pqEvmAlias)에 쌓인 잔액을 합쳐 냅니다.
  async function sendPqContract(tx: ContractTx, label: string): Promise<SentContract> {
    if (!vault || !pqAccount) throw new Error("양자내성 계정(SEED)이 없는 지갑입니다.");
    if (sendInFlightRef.current) throw new Error("거래를 이미 제출하고 있습니다. 버튼을 다시 누르지 마세요.");
    sendInFlightRef.current = true;
    try {
      if (!networkOk || !networkStatus?.readyForTransactions || networkStatus.recoveryActive) {
        throw new Error("노드가 거래 가능한 정상 상태인지 지갑 탭에서 새로고침으로 먼저 확인해 주세요.");
      }
      setBusy(true);
      const [latestNonceHex, pendingNonceHex, pqBalanceHex, aliasBalanceHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [pqAccount.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [pqAccount.address, "pending"]),
        rpcCall<string>(rpcUrl, "eth_getBalance", [pqAccount.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getBalance", [pqEvmAlias, "latest"])
      ]);
      const latestNonce = parseHexQuantity(latestNonceHex);
      const pendingNonce = parseHexQuantity(pendingNonceHex);
      assertNoPendingTransaction(latestNonce, pendingNonce);
      const estimate = parseHexQuantity(await rpcCall<string>(rpcUrl, "eth_estimateGas", [
        { from: pqEvmAlias, to: tx.to, data: tx.data, value: toQuantity(tx.value) }
      ]));
      const quote = await fetchFeeQuote(rpcUrl, pqAccount.address);
      const { gasLimit, gasPrice } = pqEvmGas(quote, BigInt(tx.data.replace(/^0x/, "").length), estimate);
      assertSufficientBalance(parseHexQuantity(pqBalanceHex) + parseHexQuantity(aliasBalanceHex), tx.value, 1, gasLimit * gasPrice);
      const signed = signPqEvmCall(pqAccount, tx.to, tx.value, tx.data, gasLimit, gasPrice, pendingNonce);
      const hash = await rpcCall<string>(rpcUrl, "ieum_sendSignedTransaction", [signed]);
      setTransferHistory(saveTransfer(vault.address, {
        hash,
        to: tx.to,
        amount: formatEther(tx.value),
        sentAt: new Date().toISOString(),
        status: "pending",
        nonce: pendingNonce.toString()
      }));
      setMessage(`${label} 거래를 ieum1 계정으로 제출했습니다. 블록 확정을 확인하고 있습니다.`);
      const status = await confirmTransaction(hash);
      setTransferHistory(updateTransferStatus(vault.address, hash, status));
      if (status !== "confirmed") throw new Error(confirmationMessage(status));
      const receipt = await rpcCall<{ status?: string; logs?: { address: string; topics: string[] }[] }>(rpcUrl, "eth_getTransactionReceipt", [hash]);
      setMessage(`${label}: ${confirmationMessage(status)}`);
      return { hash, logs: receipt?.logs ?? [] };
    } catch (error) {
      const friendly = submissionErrorMessage(error);
      throw friendly === String(error) ? error : new Error(friendly);
    } finally {
      setBusy(false);
      sendInFlightRef.current = false;
    }
  }

  function chooseContractAccount(next: ContractAccount) {
    setContractAccount(next);
    try { localStorage.setItem(CONTRACT_ACCOUNT_KEY, next); } catch { /* 저장 실패 시 이번 실행에만 적용 */ }
  }

  async function rebroadcastTransfer(item: TransferHistoryItem) {
    if (!vault || !item.rawTransaction || busy || sendInFlightRef.current) return;
    sendInFlightRef.current = true;
    setBusy(true);
    try {
      const [latestHex, pendingHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "pending"])
      ]);
      const originalNonce = BigInt(item.nonce ?? "-1");
      const latestNonce = parseHexQuantity(latestHex);
      const pendingNonce = parseHexQuantity(pendingHex);
      if (latestNonce > originalNonce) {
        throw new Error("이 nonce는 이미 사용됐습니다. 재전송하지 않고 거래 상태를 다시 확인합니다.");
      }
      if (pendingNonce > latestNonce) {
        throw new Error("다른 거래가 이미 처리 중입니다. 기존 거래가 끝날 때까지 기다려 주세요.");
      }
      if (latestNonce !== originalNonce) {
        throw new Error("현재 nonce와 원래 거래 nonce가 달라 안전하게 재전송할 수 없습니다.");
      }
      const returnedHash = await rpcCall<string>(rpcUrl, "eth_sendRawTransaction", [item.rawTransaction]);
      if (returnedHash.toLowerCase() !== item.hash.toLowerCase()) {
        throw new Error("재전송 결과 해시가 원래 거래와 달라 중단했습니다.");
      }
      setTransferHistory(updateTransferStatus(vault.address, item.hash, "pending"));
      setMessage("새 거래를 만들지 않고 원래 서명 거래를 다시 전파했습니다. 블록 확정을 확인합니다.");
      const status = await confirmTransaction(item.hash);
      setTransferHistory(updateTransferStatus(vault.address, item.hash, status));
      setMessage(confirmationMessage(status));
    } catch (error) {
      setMessage(submissionErrorMessage(error));
    } finally {
      setBusy(false);
      sendInFlightRef.current = false;
    }
  }

  async function prepareOfflineTransfer() {
    if (!vault) return;
    try {
      if (!networkOk || !networkStatus?.readyForTransactions || networkStatus.recoveryActive) {
        throw new Error("노드가 송금 가능한 정상 상태인지 먼저 새로고침으로 확인해 주세요.");
      }
      setBusy(true);
      const recipient = (await resolveRecipient(to, namesCall)).address;
      const value = validateTransfer(recipient, amount);
      assertSufficientBalance(balance, value);
      const [chainHex, latestNonceHex, pendingNonceHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_chainId", []),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "pending"])
      ]);
      if (parseHexQuantity(chainHex) !== BigInt(CHAIN_ID)) {
        throw new Error(`IEUM Mainnet(Chain ID ${CHAIN_ID})에 연결되지 않았습니다.`);
      }
      const latestNonce = parseHexQuantity(latestNonceHex);
      const pendingNonce = parseHexQuantity(pendingNonceHex);
      assertNoPendingTransaction(latestNonce, pendingNonce);
      const transaction = createOfflineUnsignedTransaction(
        pendingNonce, recipient, value
      );
      const json = JSON.stringify(transaction, null, 2);
      setOfflineUnsigned(transaction);
      setOfflineJson(json);
      setOfflineQr(await QRCode.toDataURL(`ieum-unsigned-v1:${JSON.stringify(transaction)}`, { width: 520, margin: 2, errorCorrectionLevel: "M" }));
      setSignedRaw("");
      setSignedReview(null);
      setMessage("콜드월렛으로 옮길 거래 파일을 만들었습니다. 받는 주소와 수량을 다시 확인하세요.");
    } catch (error) {
      setMessage(submissionErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function saveOfflineJson() {
    if (!offlineJson) return;
    const blob = new Blob([offlineJson], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ieum-unsigned-${offlineUnsigned?.nonce ?? "transaction"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function inspectOfflineSignature() {
    if (!vault || !offlineUnsigned) return;
    try {
      const review = reviewSignedTransaction(signedRaw);
      assertSignedTransactionMatches(review, offlineUnsigned, vault.address);
      setSignedReview(review);
      setMessage("서명 결과가 처음 만든 거래와 정확히 일치합니다. 이제 전송할 수 있습니다.");
    } catch (error) {
      setSignedReview(null);
      setMessage(String(error));
    }
  }

  async function broadcastOfflineSignature() {
    if (!vault || !offlineUnsigned || !signedReview) return;
    try {
      setBusy(true);
      assertSignedTransactionMatches(signedReview, offlineUnsigned, vault.address);
      const [latestNonceHex, pendingNonceHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "pending"])
      ]);
      assertSignedNonceReady(
        BigInt(offlineUnsigned.nonce),
        parseHexQuantity(latestNonceHex),
        parseHexQuantity(pendingNonceHex)
      );
      const hash = await rpcCall<string>(rpcUrl, "eth_sendRawTransaction", [signedReview.raw]);
      const shownAmount = formatEther(BigInt(offlineUnsigned.value));
      setTxHash(hash);
      setTransferHistory(saveTransfer(vault.address, {
        hash,
        to: offlineUnsigned.to,
        amount: shownAmount,
        sentAt: new Date().toISOString(),
        status: "pending",
        rawTransaction: signedReview.raw,
        nonce: String(offlineUnsigned.nonce)
      }));
      setTransferPageNumber(1);
      setOfflineUnsigned(null);
      setOfflineJson("");
      setOfflineQr("");
      setSignedRaw("");
      setSignedReview(null);
      setTo("");
      setAmount("");
      setMessage("콜드월렛 서명 거래를 제출했습니다. 블록 확정을 확인하고 있습니다.");
      await refresh();
      const status = await confirmTransaction(hash);
      setTransferHistory(updateTransferStatus(vault.address, hash, status));
      setMessage(confirmationMessage(status));
    } catch (error) {
      setMessage(submissionErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function storeProfile(event: FormEvent) {
    event.preventDefault();
    if (!vault) return;
    try {
      const saved = saveProfile(vault.address, { ...profile, onboardingDone: true });
      setProfile(saved);
      setShowOnboarding(false);
      setMessage("내 정보를 저장했습니다. 이메일은 이 기기에만 보관됩니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function copyAddress() {
    if (!vault) return;
    await navigator.clipboard.writeText(vault.address);
    setMessage("내 지갑 주소를 복사했습니다.");
  }

  async function openAahSite() {
    try {
      await invoke("open_aah_site");
      setMessage("IEUM 사이트를 별도 보안 창으로 열었습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function openExplorer() {
    try {
      await invoke("open_ieum_explorer");
      setMessage("IEUM 읽기 전용 블록 익스플로러를 열었습니다.");
    } catch (error) { setMessage(String(error)); }
  }

  async function openAahClub() {
    try {
      await invoke("open_aah_club");
      setMessage("AAH 길드 커뮤니티를 별도 보안 창으로 열었습니다.");
    } catch (error) { setMessage(`AAH 길드 커뮤니티 열기 실패: ${String(error)}`); }
  }

  async function openIeumPage(page: string, label: string) {
    try {
      await invoke("open_ieum_page", { page });
      setMessage(`${label}을(를) 별도 보안 창으로 열었습니다.`);
    } catch (error) { setMessage(`${label} 열기 실패: ${String(error)}`); }
  }

  async function beginUsdtDeposit() {
    if (!vault) return;
    try {
      setBusy(true);
      setSwapQuote(null);
      setSwapProgress(null);
      const session = await createDepositSession(usdtNetwork, vault.address);
      setDeposit(session);
      setMessage(`${usdtNetwork} USDT 전용 입금주소를 발급했습니다.`);
    } catch (error) {
      setMessage(`USDT 입금 서비스를 시작하지 못했습니다: ${String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function refreshSwap() {
    if (!deposit) return;
    try {
      setBusy(true);
      const progress = await getSwapStatus(deposit.swapId);
      setSwapProgress(progress);
      if (progress.depositedAmount) setUsdtAmount(progress.depositedAmount);
      setMessage("입금 및 교환 상태를 새로 확인했습니다.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function quoteSwap() {
    if (!deposit) return;
    try {
      setBusy(true);
      const value = validateUsdtAmount(usdtAmount);
      const quote = await requestQuote(deposit.swapId, value);
      setSwapQuote(quote);
      setMessage("IEUM 교환 견적을 받았습니다. 만료 전에 내용을 확인해 주세요.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function confirmSwap() {
    if (!swapQuote) return;
    if (quoteIsExpired(swapQuote)) {
      setSwapQuote(null);
      setMessage("견적이 만료되었습니다. 새 견적을 받아 주세요.");
      return;
    }
    try {
      setBusy(true);
      setSwapProgress(await executeSwap(swapQuote.quoteId));
      setMessage("USDT를 IEUM로 교환했습니다. 이제 내 지갑으로 받을 수 있습니다.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function receiveAah() {
    if (!deposit || !vault) return;
    try {
      setBusy(true);
      setSwapProgress(await withdrawAah(deposit.swapId, vault.address));
      setMessage("내 IEUM 지갑으로 출금을 요청했습니다.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function sendToAddress(address: string, value: bigint, nonce: number): Promise<string> {
    if (!wallet) throw new Error("지갑 잠금을 먼저 해제해 주세요.");
    const raw = await wallet.signTransaction({
      type: 0,
      chainId: CHAIN_ID,
      nonce,
      to: address,
      value,
      gasLimit: 21_000n,
      gasPrice: 1n
    });
    return rpcCall<string>(rpcUrl, "eth_sendRawTransaction", [raw]);
  }

  async function updateSocial(next: SocialBook) {
    if (!vault) return;
    setSocialBook(next);
    await saveSocialBook(vault.address, next, vault.privateKey);
  }

  async function submitFriend(event: FormEvent) {
    event.preventDefault();
    try {
      await updateSocial(addFriend(socialBook, friendName, friendAddress, friendPeerId));
      setFriendName("");
      setFriendAddress("");
      setFriendPeerId("");
      setMessage("친구를 주소록에 저장했습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function sendChat(event: FormEvent) {
    event.preventDefault();
    if (!vault) return;
    try {
      if (!communicationEnabled) throw new Error("채팅 화면에서 통신 수신을 먼저 켜 주세요.");
      const recipients = chatScope === "direct"
        ? socialBook.friends.filter((friend) => friend.id === chatTargetId)
        : groupRecipients(socialBook, chatTargetId);
      if (recipients.length === 0) throw new Error("대화 상대 또는 채팅방을 선택해 주세요.");
      const roomId = chatScope === "direct"
        ? [vault.address.toLowerCase(), recipients[0].address.toLowerCase()].sort().join(":")
        : chatTargetId;
      const outgoing: ChatMessage = {
        id: crypto.randomUUID(),
        scope: chatScope,
        roomId,
        senderAddress: vault.address,
        senderName: profile.nickname || "IEUM 사용자",
        text: chatText.trim(),
        sentAt: new Date().toISOString()
      };
      const count = await sendEncryptedChat(rpcUrl, recipients, outgoing, chatSecret);
      setChatMessages((current) => [...current, outgoing]);
      setChatText("");
      setMessage(`${count}명에게 암호화 메시지를 보냈습니다.`);
    } catch (error) {
      setMessage(String(error));
    }
  }

  function newChatSecret() {
    setChatSecret(createRoomSecret());
    setChatMessages([]);
    setMessage("새 채팅방 보안 키를 만들었습니다. 상대에게 안전한 별도 경로로 전달하세요.");
  }

  function openFriendChat(friendId: string) {
    setChatScope("direct");
    setChatTargetId(friendId);
    setChatMessages([]);
    setTab("chat");
  }

  function openGroupChat(selectedGroupId: string) {
    setChatScope("group");
    setChatTargetId(selectedGroupId);
    setChatMessages([]);
    setTab("chat");
  }

  function openRandomFriendChat() {
    if (socialBook.friends.length === 0) {
      setMessage("랜덤 대화를 시작하려면 친구를 먼저 한 명 이상 추가해 주세요.");
      setTab("social");
      return;
    }
    const index = crypto.getRandomValues(new Uint32Array(1))[0] % socialBook.friends.length;
    const friend = socialBook.friends[index];
    openFriendChat(friend.id);
    setMessage(`${friend.name}님과 랜덤 대화를 시작합니다.`);
  }

  async function submitGroup(event: FormEvent) {
    event.preventDefault();
    try {
      const next = createGroup(socialBook, groupName, selectedFriendIds);
      await updateSocial(next);
      setGroupName("");
      setSelectedFriendIds([]);
      setMessage("그룹과 초대 코드를 만들었습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function sendGroup(event: FormEvent) {
    event.preventDefault();
    if (!vault) return;
    try {
      setBusy(true);
      const recipients = groupRecipients(socialBook, groupId);
      const value = validateTransfer(recipients[0]?.address ?? "", groupAmount);
      assertSufficientBalance(balance, value, recipients.length);
      const [latestNonceHex, pendingNonceHex] = await Promise.all([
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "latest"]),
        rpcCall<string>(rpcUrl, "eth_getTransactionCount", [vault.address, "pending"])
      ]);
      const latestNonce = parseHexQuantity(latestNonceHex);
      const pendingNonce = parseHexQuantity(pendingNonceHex);
      assertNoPendingTransaction(latestNonce, pendingNonce);
      const lastNonce = pendingNonce + BigInt(recipients.length - 1);
      nonceToSafeNumber(lastNonce);
      const firstNonce = nonceToSafeNumber(pendingNonce);
      const hashes: string[] = [];
      // 현재 체인에는 원자적 다중 송금이 없어 각 구성원에게 순차 전송합니다.
      for (let index = 0; index < recipients.length; index += 1) {
        hashes.push(await sendToAddress(recipients[index].address, value, firstNonce + index));
      }
      setTxHash(hashes.at(-1) ?? "");
      setGroupAmount("");
      setMessage(`${hashes.length}명에게 그룹 송금을 요청했습니다.`);
    } catch (error) {
      setMessage(`그룹 송금 중단: ${submissionErrorMessage(error)} (이미 접수된 거래는 취소되지 않습니다.)`);
    } finally {
      setBusy(false);
    }
  }

  function completeDevelopmentAd() {
    if (!vault) return;
    if (remainingRewardMs(rewardStatus) > 0) {
      setMessage("아직 다음 광고 보상 시간이 되지 않았습니다.");
      return;
    }
    const confirmedAt = new Date().toISOString();
    localStorage.setItem(`aah-reward-${vault.address.toLowerCase()}`, confirmedAt);
    setRewardStatus(createDevelopmentRewardStatus(confirmedAt));
    setMessage("개발 모드 광고 완료를 기록했습니다. 실제 IEUM 지급은 보상 서버 연동 후 활성화됩니다.");
  }

  function lock() {
    void finishCall("call_ended", true);
    setVault(null);
    setBalance(0n);
    setNetworkOk(false);
    setNetworkStatus(null);
    autoRefreshAddressRef.current = "";
    setSocialBook(EMPTY_SOCIAL_BOOK);
    setProfile(EMPTY_PROFILE);
    setChatSecret("");
    setChatMessages([]);
    setTransferHistory([]);
    setAuditEntries([]);
    setPassword("");
    setMessage("지갑을 잠갔습니다.");
  }

  function changeAutoLock(minutes: number) {
    setAutoLockMinutes(minutes);
    localStorage.setItem("ieum-auto-lock-minutes", String(minutes));
    setMessage(`자동 잠금을 ${minutes}분으로 설정했습니다.`);
  }

  function changeCommunicationEnabled(enabled: boolean) {
    setCommunicationEnabled(enabled);
    localStorage.setItem("ieum-communication-enabled", String(enabled));
    if (!enabled) {
      setIncomingCall(null);
      void finishCall("call_ended", true);
    }
    setMessage(enabled
      ? `${walletEdition === "normal" ? "Normal" : "Light"} 월렛 통신 수신을 켰습니다.`
      : "채팅과 통화 수신을 껐습니다.");
  }

  async function loadAuditEntries() {
    try {
      const entries = await invoke<CallAuditEvent[]>("read_call_audit");
      setAuditEntries(entries);
      setMessage(`최근 통화 감사 기록 ${entries.length}건을 불러왔습니다.`);
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function clearAuditEntries() {
    try {
      await invoke("clear_call_audit");
      setAuditEntries([]);
      setMessage("이 기기의 통화 감사 기록을 삭제했습니다.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  if (!vault) {
    return (
      <main className="shell narrow">
        <header><img className="logo" src={ieumOrbitLogo} alt="IEUM" /><div><h1>IEUM Wallet</h1><p>가볍고 안전한 IEUM 지갑</p></div><LanguageSelect language={language} /></header>
        {screen === "home" && (
          <section className="card hero">
            <span className="eyebrow">CHAIN ID {CHAIN_ID}</span>
            <h2>{hasVault ? "다시 오신 것을 환영해요" : "첫 지갑을 만들어 볼까요?"}</h2>
            {hasVault ? (
              <form onSubmit={unlock} className="stack">
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                  autoFocus autoComplete="current-password"
                  placeholder="지갑 비밀번호" required />
                <button disabled={busy}>지갑 열기</button>
              </form>
            ) : (
              <div className="actions">
                <button onClick={() => { setScreen("create"); generate(); }}>새 지갑 만들기</button>
                <button className="secondary" onClick={() => setScreen("restore")}>지갑 복원</button>
              </div>
            )}
          </section>
        )}
        {screen === "create" && (
          <section className="card">
            <button className="text-button" onClick={() => setScreen("home")}>← 돌아가기</button>
            <h2>SEED를 반드시 적어 두세요</h2>
            <p className="warning">아래 12단어를 잃으면 지갑을 복구할 수 없습니다. 누구에게도 보여주지 마세요.</p>
            <div className="seed-grid">{seed.split(" ").map((word, i) => <span key={i}><b>{i + 1}</b>{word}</span>)}</div>
            <h3>백업한 단어를 다시 확인해 주세요</h3>
            <div className="backup-challenge">{backupChallenge.map((index, position) =>
              <label key={index}>{index + 1}번째 단어<input value={backupAnswers[position]}
                autoComplete="off" spellCheck={false}
                onChange={event => setBackupAnswers(current => current.map((value, item) => item === position ? event.target.value : value))} /></label>
            )}</div>
            <label className="check"><input type="checkbox" checked={backupConfirmed}
              onChange={(e) => setBackupConfirmed(e.target.checked)} /> 오프라인에 안전하게 백업했습니다.</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="암호화 비밀번호(8자 이상)" />
            <button onClick={() => saveWallet(new Wallet(privateKey), seed).catch((e) => setMessage(String(e)))}
              disabled={!seed || !backupConfirmed || !verifySeedChallenge(seed.split(" "), backupChallenge, backupAnswers)}>지갑 저장</button>
          </section>
        )}
        {screen === "restore" && (
          <section className="card">
            <button className="text-button" onClick={() => setScreen("home")}>← 돌아가기</button>
            <h2>기존 지갑 복원</h2>
            <form onSubmit={restore} className="stack">
              <textarea value={seed} onChange={(e) => setSeed(e.target.value)}
                placeholder="12단어 SEED (SEED 또는 개인키 중 하나)" />
              <div className="divider">또는</div>
              <input type="password" value={privateKey} onChange={(e) => setPrivateKey(e.target.value)}
                placeholder="0x로 시작하는 Private Key" />
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="새 지갑 비밀번호(8자 이상)" required />
              {seed && <label className="check"><input type="checkbox" checked={backupConfirmed}
                onChange={(e) => setBackupConfirmed(e.target.checked)} /> SEED 백업 책임을 확인했습니다.</label>}
              {seed && backupChallenge.length > 0 && <div className="backup-challenge">{backupChallenge.map((index, position) =>
                <label key={index}>{index + 1}번째 단어<input value={backupAnswers[position]}
                  autoComplete="off" spellCheck={false}
                  onChange={event => setBackupAnswers(current => current.map((value, item) => item === position ? event.target.value : value))} /></label>
              )}</div>}
              <button disabled={busy || (!seed && !privateKey)}>복원하고 저장</button>
            </form>
          </section>
        )}
        {screen === "home" && <details className="card compact-card vault-import">
          <summary><b>다른 PC의 암호화 금고 가져오기</b><span>기기 변경·복구할 때만 사용</span></summary>
          <div className="stack import-body">
            <p className="muted">내보낼 때 사용하던 금고 비밀번호로 파일과 지갑 주소를 검증합니다. 위의 ‘지갑 열기’ 비밀번호와는 별도 입력입니다.</p>
            <input type="password" value={importPassword} onChange={event => setImportPassword(event.target.value)}
              placeholder="가져올 금고 파일의 비밀번호" autoComplete="off" />
            <label className="button-link">.aahvault 파일 선택<input type="file" accept=".aahvault,application/json" hidden
              onChange={event => { const file = event.currentTarget.files?.[0]; if (file) void importEncryptedVault(file); event.currentTarget.value = ""; }} /></label>
          </div>
        </details>}
        <VersionStatus status={updateStatus} busy={updateBusy} onCheck={() => void checkUpdate()} onInstall={() => void installUpdate()} />
        {message && <div className="toast">{message}</div>}
      </main>
    );
  }

  return (
    <main className="shell">
      <header><img className="logo" src={ieumOrbitLogo} alt="IEUM" /><div><h1>{profile.nickname || "IEUM Wallet"}</h1><p className={networkOk ? "online" : ""}>● {networkOk ? "IEUM 네트워크 연결됨" : "연결 확인 필요"}</p></div><LanguageSelect language={language} />{!networkOk && <button className="secondary small" onClick={() => setShowNetworkSettings(true)}>연결 문제</button>}<button className="secondary small" onClick={lock}>잠금</button></header>
      <nav className="tabs" aria-label="주요 기능">
        <button className={tab === "wallet" ? "active" : ""} onClick={() => setTab("wallet")}>지갑</button>
        <button className={tab === "services" ? "active" : ""} onClick={() => setTab("services")}>이음 서비스</button>
        <button className={tab === "grow" ? "active" : ""} onClick={() => setTab("grow")}>이음마당</button>
        {showUsdtExchange && <button className={tab === "exchange" ? "active" : ""} onClick={() => setTab("exchange")}>USDT 교환</button>}
        {showAdRewards && <button className={tab === "reward" ? "active" : ""} onClick={() => setTab("reward")}>광고 보상</button>}
        <button className={tab === "social" ? "active" : ""} onClick={() => setTab("social")}>친구·그룹</button>
        <button className={tab === "chat" ? "active" : ""} onClick={() => setTab("chat")}>채팅</button>
        <button className={tab === "site" ? "active" : ""} onClick={() => setTab("site")}>IEUM 사이트</button>
        <button className={tab === "profile" ? "active" : ""} onClick={() => setTab("profile")}>내 정보</button>
      </nav>
      {tab === "wallet" && <>
      <section className="balance-card">
        <span>사용 가능 잔액</span><strong>{formatAah(balance)}</strong>
        {myName && <b className="my-name">{myName}</b>}
        <code>{vault.address}</code>
        <div className="balance-actions"><button onClick={refresh} disabled={busy}>잔액 새로고침</button><button className="secondary" onClick={copyAddress}>주소 복사</button>{qr && <img src={qr} alt="내 지갑 주소 QR" />}</div>
      </section>
      <QuantumAccountPanel vault={vault} rpcUrl={rpcUrl} legacyBalance={balance}
        networkReady={Boolean(networkOk && networkStatus?.readyForTransactions && !networkStatus.recoveryActive)} onSubmitted={refresh} />
      <details className="utility-disclosure wallet-backup" onToggle={event => {
        if (!event.currentTarget.open) {
          setShowBackupSecret(false);
          setBackupWarningAccepted(false);
        }
      }}>
        <summary>
          <span className="utility-icon backup-icon" aria-hidden="true">◆</span>
          <span className="utility-title"><strong>지갑 백업</strong><small>SEED·개인키를 안전하게 확인하고 보관해요</small></span>
          <span className="utility-action">열기</span>
        </summary>
        <div className="disclosure-body backup-panel">
          <p className="warning">이 화면을 촬영하거나 온라인 메모·이메일에 저장하지 마세요. 이 값을 아는 사람은 지갑의 IEUM을 모두 옮길 수 있습니다.</p>
          <p>{vault.mnemonic ? "이 지갑은 SEED 또는 개인키로 복구할 수 있습니다." : "기존 금고에는 SEED가 저장되지 않아 다시 표시할 수 없습니다. 아래 개인키로 동일하게 복구할 수 있습니다."}</p>
          <label className="check"><input type="checkbox" checked={backupWarningAccepted} onChange={event => {
            setBackupWarningAccepted(event.target.checked);
            if (!event.target.checked) setShowBackupSecret(false);
          }} /> 주변에 사람이 없고 안전한 오프라인 장소에 기록하겠습니다.</label>
          {backupWarningAccepted && <>
            <button type="button" className="secondary" onClick={() => setShowBackupSecret(value => !value)}>{showBackupSecret ? "복구 정보 숨기기" : "복구 정보 보기"}</button>
            {showBackupSecret && <div className="backup-secret">
              {vault.mnemonic && <><b>12단어 SEED</b><code>{vault.mnemonic}</code></>}
              <b>개인키</b><code>{vault.privateKey}</code>
              <div className="actions">
                {vault.mnemonic && <button type="button" className="secondary small" onClick={() => void navigator.clipboard.writeText(vault.mnemonic ?? "")}>SEED 복사</button>}
                <button type="button" className="secondary small" onClick={() => void navigator.clipboard.writeText(vault.privateKey)}>개인키 복사</button>
              </div>
            </div>}
          </>}
          <hr />
          <button type="button" onClick={() => void exportEncryptedVault()}>암호화 금고 파일 내보내기</button>
          <p className="muted">파일은 보통 PC의 <b>다운로드</b> 폴더에 저장됩니다. Windows는 파일 탐색기 → 다운로드, macOS는 Finder → 다운로드, Linux는 파일 관리자 → 다운로드에서 확인하세요. 브라우저 다운로드 목록의 ‘폴더에서 보기’로도 찾을 수 있습니다.</p>
          <p className="muted">파일은 AES-256-GCM 암호문이며 가져올 때 현재 금고 비밀번호가 필요합니다. 파일과 비밀번호는 서로 다른 장소에 보관하세요.</p>
        </div>
      </details>
      <div className="columns">
        <section className="card">
          <h2>IEUM 보내기</h2>
          <form onSubmit={requestSend} className="stack">
            <label>받는 주소<input value={to} onChange={(e) => { setTo(e.target.value); setPendingTransfer(null); }} placeholder="0x..., ieum1... 또는 이름.ieum" required /></label>
            <label>수량<input value={amount} onChange={(e) => { setAmount(e.target.value); setPendingTransfer(null); }} inputMode="decimal" placeholder="0.0" required /></label>
            <p className="muted">기본 수수료: gas 21,000 × gasPrice 1 · IEUM Chain ID 21004</p>
            <p className="muted">선셋(메인넷 높이 10) 이후 0x 계정에서는 ieum1 주소로만 보낼 수 있어요. 0x 주소로 보내려면 ieum1 계정에서 보내세요.</p>
            <button disabled={busy}>확인 후 전송</button>
          </form>
        </section>
        <section className="card network-summary">
          <h2>네트워크</h2>
          <p className={networkOk ? "online" : "warning"}>{networkOk ? "정상 연결됨" : "연결을 확인해 주세요"}</p>
          {networkStatus && <dl className="network-status">
            <dt>노드</dt><dd>v{networkStatus.nodeVersion} · 프로토콜 {networkStatus.protocolVersion}</dd>
            <dt>피어</dt><dd>{networkStatus.peers}개</dd>
            <dt>동기화</dt><dd>{networkStatus.syncProgress.toFixed(1)}%</dd>
            <dt>최종 확정 블록</dt><dd>{networkStatus.finalizedHeight.toLocaleString()}</dd>
            <dt>복구 상태</dt><dd className={networkStatus.recoveryActive ? "warning" : "online"}>{networkStatus.recoveryActive ? "복구안 처리 중" : "정상"}</dd>
          </dl>}
          <button className="secondary" onClick={() => setShowNetworkSettings((value) => !value)}>
            {showNetworkSettings ? "설정 닫기" : "문제 해결·고급 설정"}
          </button>
          {showNetworkSettings && <div className="network-details">
            <label>IEUM 노드 RPC<input value={rpcUrl} onChange={(e) => setRpcUrl(e.target.value)} /></label>
            <button className="secondary" onClick={refresh}>연결 다시 확인</button>
            <button className="secondary" onClick={openExplorer}>읽기 전용 익스플로러</button>
            <dl><dt>에디션</dt><dd>{walletEdition === "normal" ? "Normal (내장 Core)" : "Light (원격 RPC)"}</dd><dt>Chain ID</dt><dd>{CHAIN_ID}</dd><dt>기본 RPC</dt><dd>{defaultRpcUrl.replace(/^https?:\/\//, "")}</dd></dl>
          </div>}
        </section>
      </div>
      {walletEdition === "normal" ? <MyNodeCard wallet={wallet} pqAccount={pqAccount} /> : <NodeRewardPromo />}
      <details className="utility-disclosure offline-transfer">
        <summary>
          <span className="utility-icon cold-icon" aria-hidden="true">❄</span>
          <span className="utility-title"><strong>USB 콜드월렛</strong><small>인터넷 없는 기기에서 거래를 안전하게 서명해요</small></span>
          <span className="utility-action">열기</span>
        </summary>
        <div className="disclosure-body">
        <p>위의 받는 주소와 수량을 입력한 뒤 아래 순서대로 진행하세요. 개인키나 금고 파일은 이 온라인 지갑으로 가져오지 않습니다.</p>
        <ol className="offline-steps">
          <li><b>거래 파일 만들기</b><span>현재 nonce와 IEUM Mainnet 정보를 자동으로 넣습니다.</span></li>
          <li><b>콜드월렛에서 확인·서명</b><span>JSON만 USB로 옮기고 주소와 수량을 확인합니다.</span></li>
          <li><b>서명 결과 확인·전송</b><span>원래 거래와 정확히 같은지 검사한 뒤 네트워크에 전송합니다.</span></li>
        </ol>
        <button type="button" onClick={prepareOfflineTransfer} disabled={busy || !to || !amount}>
          1. 콜드월렛용 거래 만들기
        </button>
        {offlineJson && <div className="offline-box">
          <div className="offline-qr"><h3>2. 콜드월렛에 QR 보여주기</h3><p>USB가 없어도 콜드월렛의 카메라로 이 QR을 읽을 수 있습니다.</p>{offlineQr && <><img src={offlineQr} alt="서명 전 IEUM 거래 QR"/><a className="button-link" href={offlineQr} download={`ieum-unsigned-${offlineUnsigned?.nonce ?? "transaction"}.png`}>QR 이미지 저장</a></>}</div>
          <label>서명 전 거래 JSON<textarea value={offlineJson} readOnly spellCheck={false} /></label>
          <div className="actions">
            <button type="button" className="secondary" onClick={saveOfflineJson}>JSON 파일로 저장</button>
            <button type="button" className="secondary" onClick={() => navigator.clipboard.writeText(offlineJson)}>JSON 복사</button>
          </div>
          <label>콜드월렛에서 가져온 서명 결과
            <textarea value={signedRaw} onChange={(event) => {
              setSignedRaw(event.target.value);
              setSignedReview(null);
            }} placeholder="0x로 시작하는 서명된 Raw Transaction을 붙여 넣으세요." spellCheck={false} />
          </label>
          <label className="button-link">서명 QR 이미지 읽기<input type="file" accept="image/*" hidden onChange={async event => {try{const file=event.currentTarget.files?.[0];if(!file)return;const Detector=(window as unknown as {BarcodeDetector?:new(options?:{formats?:string[]})=>{detect(source:ImageBitmapSource):Promise<Array<{rawValue:string}>>}}).BarcodeDetector;if(!Detector)throw new Error("이 환경에서는 QR 이미지 읽기를 지원하지 않습니다. 서명 문자열을 붙여 넣어 주세요.");const bitmap=await createImageBitmap(file),items=await new Detector({formats:["qr_code"]}).detect(bitmap);bitmap.close();const raw=items[0]?.rawValue.replace(/^ieum-signed-v1:/,"");if(!raw)throw new Error("서명 QR을 찾지 못했습니다.");setSignedRaw(raw);setSignedReview(null);setMessage("서명 QR을 읽었습니다. 아래에서 거래 일치를 확인하세요.");}catch(error){setMessage(String(error));}}}/></label>
          <button type="button" className="secondary" onClick={inspectOfflineSignature} disabled={!signedRaw || busy}>
            3. 서명 결과 확인
          </button>
          {signedReview && <div className="signed-review">
            <strong>원래 거래와 일치합니다</strong>
            <dl>
              <dt>보내는 주소</dt><dd><code>{signedReview.from}</code></dd>
              <dt>받는 주소</dt><dd><code>{signedReview.to}</code></dd>
              <dt>보낼 수량</dt><dd>{formatEther(signedReview.value)} IEUM</dd>
              <dt>거래 순서</dt><dd>{signedReview.nonce}</dd>
            </dl>
            <button type="button" onClick={broadcastOfflineSignature} disabled={busy}>검토한 거래 전송</button>
          </div>}
        </div>}
        </div>
      </details>
      <section className="card">
        <h2>최근 온체인 거래</h2>
        <p className="muted">IEUM Manager에 확정된 보낸 거래와 받은 거래를 함께 표시합니다.</p>
        {addressHistory.length > 0 ? <>
          <ul className="transfer-list chain-history">
            {transferPage(addressHistory, addressHistoryPage).map((item) => <li key={item.hash}>
              <div className="chain-history-heading"><strong className={`direction ${item.direction}`}>{directionLabel(item.direction)}</strong><b>{formatEther(BigInt(item.value))} IEUM</b></div>
              <span>{item.direction === "received" ? `보낸 주소 ${item.sender}` : `받는 주소 ${item.recipient}`}</span>
              <code>{item.hash}</code><small>블록 {item.blockHeight} · {new Date(item.timestamp * 1000).toLocaleString()}</small>
            </li>)}
          </ul>
          <div className="pagination">
            <button className="secondary" disabled={addressHistoryPage <= 1} onClick={() => setAddressHistoryPage(page => page - 1)}>이전</button>
            <span>{addressHistoryPage} / {pageCount(addressHistory.length)}</span>
            <button className="secondary" disabled={addressHistoryPage >= pageCount(addressHistory.length)} onClick={() => setAddressHistoryPage(page => page + 1)}>다음</button>
          </div>
        </> : <p className="muted">확정된 온체인 거래가 없습니다.</p>}
        {addressHistoryError && <p className="warning">{addressHistoryError} 잔액 조회와 송금 기능에는 영향이 없습니다.</p>}
      </section>
      <section className="card">
        <h2>이 기기에서 보낸 거래</h2>
        {transferHistory.length > 0 ? <>
          <ul className="transfer-list">
            {transferPage(transferHistory, transferPageNumber).map((item) => <li key={item.hash}>
              <b>{item.amount} IEUM</b><span>받는 주소 {item.to}</span>
              <strong className={`tx-status ${item.status ?? "pending"}`}>
                {transferStatusLabel(item.status)}
              </strong>
              <code>{item.hash}</code><small>{new Date(item.sentAt).toLocaleString()}</small>
              {(item.status === "dropped" || item.status === "not_found") && item.rawTransaction && (
                <button type="button" className="secondary small" disabled={busy}
                  onClick={() => void rebroadcastTransfer(item)}>같은 거래 안전 재전송</button>
              )}
              {(item.status === "pending" || item.status === "delayed") && (
                <button type="button" className="secondary small" disabled={busy}
                  onClick={() => void refresh()}>거래 상태 다시 확인</button>
              )}
              {!["pending", "delayed"].includes(item.status ?? "pending") && (
                <button type="button" className="text-button danger" onClick={() => {
                  if (!window.confirm("이 기기의 목록에서만 삭제합니다. 블록체인의 거래 기록은 삭제되지 않습니다. 계속할까요?")) return;
                  setTransferHistory(removeTransfer(vault.address, item.hash));
                  setTransferPageNumber(1);
                }}>목록에서 삭제</button>
              )}
            </li>)}
          </ul>
          <div className="pagination">
            <button className="secondary" disabled={transferPageNumber <= 1}
              onClick={() => setTransferPageNumber((page) => page - 1)}>이전</button>
            <span>{transferPageNumber} / {pageCount(transferHistory.length)}</span>
            <button className="secondary" disabled={transferPageNumber >= pageCount(transferHistory.length)}
              onClick={() => setTransferPageNumber((page) => page + 1)}>다음</button>
          </div>
        </> : txHash ? <p><code>{txHash}</code></p>
          : <p className="muted">최근 전송 내역이 없습니다.</p>}
      </section>
      </>}
      {tab === "services" && vault && pqAccount && pqEvmActive && (
        <section className="card contract-account">
          <label>계약에 쓸 계정{" "}
            <select value={contractAccount} onChange={(event) => chooseContractAccount(event.target.value as ContractAccount)} disabled={busy}>
              <option value="pq">양자내성 ieum1 (권장)</option>
              <option value="legacy">기존 0x 계정</option>
            </select>
          </label>
          <p className="muted">{usePqContracts
            ? `공증·안전거래는 ieum1 계정으로 서명하고, 계약 안에서는 ${pqEvmAlias} 주소로 보입니다. 0x 계정으로 만든 기존 거래는 "기존 0x 계정"을 골라 처리하세요.`
            : "기존 0x 계정으로 계약을 호출합니다. 새 거래는 양자내성 ieum1 계정을 권장합니다."}</p>
        </section>
      )}
      {tab === "services" && vault && (
        <ServicesPanel
          key={contractAddress}
          address={contractAddress}
          ready={!!wallet && networkOk && !!networkStatus?.readyForTransactions && !networkStatus.recoveryActive}
          ethCall={namesCall}
          resolveParty={(input) => resolveRecipient(input, namesCall)}
          sendContract={sendContract}
          copy={(text, label) => void navigator.clipboard.writeText(text).then(() => setMessage(`${label}를 복사했습니다.`), () => setMessage(text))}
        />
      )}
      {tab === "services" && vault && walletEdition === "normal" && (
        <BackupPanel
          wallet={wallet}
          address={vault.address}
          ready={!!wallet && networkOk && !!networkStatus?.readyForTransactions && !networkStatus.recoveryActive}
          sendContract={(tx, label) => sendContract(tx, label, { legacy: true })}
        />
      )}
      {tab === "grow" && <div className="columns">
        <section className="card">
          <span className="eyebrow">들고만 있어도 받는 응원 보상</span>
          <h2>내 IEUM 함께 키우기</h2>
          <p>운영 중인 보유 이벤트 기간에는 최소 잔액을 만족한 일반 지갑도 매일 한 번 보상을 받을 수 있습니다. 실제 지급 여부와 금리는 이음마당의 체인 상태를 기준으로 확인하세요.</p>
          <div className="quote-box"><b>현재 99.9999 IEUM을 5% APR로 맡겼다면 하루 예상 보상</b><p><code>99.9999 × 5% ÷ 365 = 0.013698616438 IEUM</code></p></div>
          <p className="muted">예상값이며 이벤트 기간·최소 잔액·일일 한도와 스냅샷 잔액에 따라 실제 지급액이 달라질 수 있습니다.</p>
          <button type="button" onClick={openExplorer}>이음마당에서 지급 상태 보기 ↗</button>
        </section>
        <section className="card">
          <span className="eyebrow">길드 · 최대 100명</span>
          <h2>친구들과 길드 만들기</h2>
          <p>지역·취미·프로젝트 등 원하는 이름으로 길드를 만들고 이벤트를 열 수 있습니다. 길드장은 이음지기와 별도 역할입니다.</p>
          <p><b>새싹 → 길드원 → 운영진 → 부길드장 → 길드장</b></p>
          <p>길드 생성비는 1 IEUM이며 재단지갑으로 보낸 확정 거래를 이음마당에서 확인한 뒤 생성됩니다.</p>
          <code>0x356456ff1216b57a6f8891b195b42d296789b67d</code>
          <button type="button" className="secondary" onClick={openAahClub}>AAH에서 길드 커뮤니티 시작하기 ↗</button>
        </section>
        <section className="card">
          <h2>처음 오셨나요?</h2><p>AAH 가입 → 지갑 연결 → 이음 맡기기 또는 길드 참여 순서로 시작하세요.</p>
          <a href="https://aah.name" target="_blank" rel="noreferrer">AAH 가입하기 ↗</a>
          <h3>공개 소스</h3><p><a href="https://github.com/c4ei/ieum-chain" target="_blank" rel="noreferrer">Chain</a> · <a href="https://github.com/c4ei/ieum-wallet" target="_blank" rel="noreferrer">Wallet</a> · <a href="https://github.com/c4ei/ieum-manager" target="_blank" rel="noreferrer">Manager</a></p>
        </section>
      </div>}
      {showUsdtExchange && tab === "exchange" && (
        <section className="exchange-layout">
          <div className="card exchange-hero">
            <span className="eyebrow">IEUM SIMPLE SWAP · v0.0.4.3</span>
            <h2>USDT로 IEUM 받기</h2>
            <p>입금 네트워크를 고르고, 입금이 확인되면 IEUM로 교환한 뒤 현재 지갑으로 받습니다.</p>
            <ol className="swap-steps">
              <li className={deposit ? "done" : "active"}><b>1</b><span>USDT 입금</span></li>
              <li className={swapProgress?.status === "SWAPPED" || swapProgress?.status === "COMPLETED" ? "done" : deposit ? "active" : ""}><b>2</b><span>IEUM 교환</span></li>
              <li className={swapProgress?.status === "COMPLETED" ? "done" : swapProgress?.status === "SWAPPED" ? "active" : ""}><b>3</b><span>내 지갑으로 받기</span></li>
            </ol>
          </div>

          <div className="columns">
            <section className="card">
              <h2>1. 입금 네트워크</h2>
              <div className="network-options">
                {USDT_NETWORKS.map((network) => (
                  <button key={network.id} className={usdtNetwork === network.id ? "network-option active" : "network-option"}
                    onClick={() => { setUsdtNetwork(network.id); setDeposit(null); setSwapQuote(null); }}>
                    <b>{network.label} <small>{network.standard}</small></b>
                    <span>{network.description}</span>
                  </button>
                ))}
              </div>
              <button onClick={beginUsdtDeposit} disabled={busy}>USDT 입금주소 받기</button>
              <p className="warning">선택한 네트워크의 USDT만 보내세요. 다른 네트워크로 입금하면 복구되지 않을 수 있습니다.</p>
            </section>

            <section className="card deposit-card">
              <h2>USDT 입금</h2>
              {deposit ? <>
                {depositQr && <img src={depositQr} alt={`${deposit.network} USDT 입금주소 QR`} />}
                <code>{deposit.depositAddress}</code>
                {deposit.memo && <p><b>MEMO/TAG:</b> <code>{deposit.memo}</code></p>}
                <dl>
                  <dt>최소 입금</dt><dd>{deposit.minimumDeposit} USDT</dd>
                  <dt>필요 확인</dt><dd>{deposit.confirmationsRequired}회</dd>
                  <dt>상태</dt><dd>{swapProgress?.status ?? deposit.status}</dd>
                </dl>
                <button className="secondary" onClick={refreshSwap} disabled={busy}>입금 확인</button>
              </> : <p className="muted">왼쪽에서 네트워크를 선택해 전용 입금주소를 발급받으세요.</p>}
            </section>
          </div>

          <div className="columns">
            <section className="card">
              <h2>2. IEUM로 교환</h2>
              <label>확인된 USDT 수량
                <input value={usdtAmount} onChange={(event) => setUsdtAmount(event.target.value)}
                  inputMode="decimal" placeholder="예: 100" />
              </label>
              <button onClick={quoteSwap} disabled={busy || !deposit}>교환 견적 보기</button>
              {swapQuote && <div className="quote-box">
                <dl>
                  <dt>교환 전</dt><dd>{swapQuote.grossAah} IEUM</dd>
                  <dt>재단 수수료</dt><dd>{swapQuote.foundationFeeAah} IEUM</dd>
                  <dt>출금 비용</dt><dd>{swapQuote.networkFeeAah} IEUM</dd>
                  <dt>최소 수령</dt><dd><strong>{swapQuote.minimumReceivedAah} IEUM</strong></dd>
                  <dt>견적 만료</dt><dd>{new Date(swapQuote.expiresAt).toLocaleString()}</dd>
                </dl>
                <button onClick={confirmSwap} disabled={busy}>이 견적으로 교환</button>
              </div>}
            </section>

            <section className="card">
              <h2>3. 내 지갑으로 받기</h2>
              <p className="muted">출금 주소는 잠금 해제된 현재 지갑으로 고정됩니다.</p>
              <code>{vault.address}</code>
              <button onClick={receiveAah}
                disabled={busy || !deposit || !["SWAPPED", "WITHDRAWING"].includes(swapProgress?.status ?? "")}>
                IEUM 받기
              </button>
              {swapProgress?.txHash && <p>출금 거래<br/><code>{swapProgress.txHash}</code></p>}
              <p className="custody-note">입금 USDT는 고객 지급 의무가 있는 준비금입니다. 재단 수익은 견적에 표시된 서비스 수수료만 별도 회계 처리합니다.</p>
            </section>
          </div>
        </section>
      )}
      {showAdRewards && tab === "reward" && (
        <section className="card reward-card">
          <span className="eyebrow">v0.0.2.1 · 개발 연동 모드</span>
          <h2>4시간마다 광고 참여 보상</h2>
          <p className="reward-time">{formatRemaining(remainingRewardMs(rewardStatus))}</p>
          <p>판정 기준은 PC 시간이 아니라 보상 서버의 확정 시각입니다.</p>
          <dl>
            <dt>마지막 확정</dt><dd>{rewardStatus.lastConfirmedAt ?? "참여 기록 없음"}</dd>
            <dt>오늘 확정 횟수</dt><dd>{rewardStatus.dailyConfirmedCount}회</dd>
          </dl>
          <button onClick={completeDevelopmentAd} disabled={remainingRewardMs(rewardStatus) > 0}>
            개발용 광고 완료 처리
          </button>
          <p className="warning">실제 광고 재생·부정 참여 검증·IEUM 지급은 보상 서버 URL과 서명 규격 확정 후 활성화됩니다.</p>
        </section>
      )}
      {tab === "social" && (
        <div className="social-grid">
          <section className="card">
            <span className="eyebrow">v0.0.3.1</span>
            <h2>친구 추가</h2>
            <form className="stack" onSubmit={submitFriend}>
              <input value={friendName} onChange={(event) => setFriendName(event.target.value)}
                placeholder="표시할 이름" required />
              <input value={friendAddress} onChange={(event) => setFriendAddress(event.target.value)}
                placeholder="0x 지갑 주소" required />
              <input value={friendPeerId} onChange={(event) => setFriendPeerId(event.target.value)}
                placeholder="12D3KooW... 통신 PeerId" required />
              <button>주소록에 저장</button>
            </form>
            <button type="button" className="secondary random-chat" onClick={openRandomFriendChat}>친구 중 랜덤 대화</button>
            <ul className="people">
              {socialBook.friends.map((friend) => (
                <li key={friend.id}><b>{friend.name}</b><code>{friend.address}</code><small>{friend.peerId || "PeerId 재등록 필요"}</small>
                  <button type="button" className="secondary small-action" onClick={() => openFriendChat(friend.id)}>채팅 열기</button>
                </li>
              ))}
            </ul>
          </section>
          <section className="card">
            <h2>그룹 만들기</h2>
            <form className="stack" onSubmit={submitGroup}>
              <input value={groupName} onChange={(event) => setGroupName(event.target.value)}
                placeholder="그룹 이름" required />
              {socialBook.friends.map((friend) => (
                <label className="check" key={friend.id}>
                  <input type="checkbox" checked={selectedFriendIds.includes(friend.id)}
                    onChange={(event) => setSelectedFriendIds((current) =>
                      event.target.checked
                        ? [...current, friend.id]
                        : current.filter((id) => id !== friend.id)
                    )} /> {friend.name}
                </label>
              ))}
              <button disabled={socialBook.friends.length === 0}>그룹 생성</button>
            </form>
            <ul className="people">
              {socialBook.groups.map((group) => (
                <li key={group.id}>
                  <b>{group.name}</b><code>{group.inviteCode}</code>
                  <button type="button" className="secondary small-action" onClick={() => openGroupChat(group.id)}>그룹 채팅 열기</button>
                  {group.members.map((member) => {
                    const friend = socialBook.friends.find((item) => item.id === member.friendId);
                    return <label key={member.friendId}>{friend?.name ?? "알 수 없음"}
                      <select value={member.role} onChange={(event) =>
                        updateSocial(setGroupRole(socialBook, group.id, member.friendId, event.target.value as "moderator" | "audience"))
                      }>
                        <option value="audience">청중</option>
                        <option value="moderator">부방장</option>
                      </select>
                    </label>;
                  })}
                </li>
              ))}
            </ul>
          </section>
          <section className="card">
            <h2>그룹 송금</h2>
            <form className="stack" onSubmit={sendGroup}>
              <select value={groupId} onChange={(event) => setGroupId(event.target.value)} required>
                <option value="">그룹 선택</option>
                {socialBook.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
              <input value={groupAmount} onChange={(event) => setGroupAmount(event.target.value)}
                inputMode="decimal" placeholder="1명당 보낼 IEUM" required />
              <button disabled={busy}>구성원별 순차 전송</button>
            </form>
            <p className="warning">다중 송금은 일부 거래만 성공할 수 있습니다. 메인넷에서도 반드시 소액으로 먼저 확인하세요.</p>
          </section>
        </div>
      )}
      {tab === "chat" && (
        <section className="chat-layout">
          <div className="card chat-settings">
            <span className="eyebrow">IEUM CHAIN v0.21.0</span>
            <h2>종단간 암호화 채팅</h2>
            <label className="check">
              <input type="checkbox" checked={communicationEnabled}
                onChange={(event) => changeCommunicationEnabled(event.target.checked)} />
              이 기기에서 채팅·통화 수신 허용 ({walletEdition === "normal" ? "Normal" : "Light"})
            </label>
            {!communicationEnabled && <p className="warning">기본값은 수신 안 함입니다. 켠 동안에만 선택한 친구의 주소와 PeerId가 일치하는 암호화 통신을 확인합니다.</p>}
            <button type="button" className="secondary random-chat" onClick={openRandomFriendChat}>친구 중 랜덤 대화</button>
            <div className="chat-kind">
              <button type="button" className={chatScope === "direct" ? "" : "secondary"}
                onClick={() => { setChatScope("direct"); setChatTargetId(""); }}>1:1</button>
              <button type="button" className={chatScope === "group" ? "" : "secondary"}
                onClick={() => { setChatScope("group"); setChatTargetId(""); }}>1:n 방</button>
            </div>
            <select value={chatTargetId} onChange={(event) => setChatTargetId(event.target.value)}>
              <option value="">{chatScope === "direct" ? "친구 선택" : "채팅방 선택"}</option>
              {(chatScope === "direct" ? socialBook.friends : socialBook.groups).map((item) =>
                <option key={item.id} value={item.id}>{item.name}</option>
              )}
            </select>
            <label>채팅방 보안 키
              <input type="password" value={chatSecret} onChange={(event) => setChatSecret(event.target.value.trim())}
                placeholder="상대와 확인한 64자리 키" />
            </label>
            <button type="button" className="secondary" onClick={newChatSecret}>새 보안 키 만들기</button>
            <p className="warning">보안 키는 채팅으로 보내지 말고 직접 만나거나 확인된 별도 경로로 공유하세요. 메시지는 원장에 저장되지 않으며 앱을 닫으면 대화 화면에서 사라집니다.</p>
          </div>
          <div className="card chat-panel">
            <div className="chat-messages" aria-live="polite">
              {chatMessages.length === 0 && <p className="muted">아직 표시할 메시지가 없습니다.</p>}
              {chatMessages.map((item) => (
                <article key={item.id} className={item.senderAddress === vault.address ? "mine" : ""}>
                  <b>{item.senderName}</b><p>{item.text}</p>
                  <small>{new Date(item.sentAt).toLocaleTimeString()}</small>
                </article>
              ))}
            </div>
            <form className="chat-compose" onSubmit={sendChat}>
              <textarea value={chatText} onChange={(event) => setChatText(event.target.value)}
                maxLength={4000} placeholder="메시지 입력" required />
              <button disabled={busy || !communicationEnabled || !chatTargetId || chatSecret.length !== 64}>암호화해 보내기</button>
            </form>
          </div>
          <div className="card call-panel">
            <div>
              <span className="eyebrow">WEBRTC · DTLS-SRTP</span>
              <h2>보안 화상통화</h2>
              <p className="muted">영상·음성은 상대 기기와 암호화 전송되며 녹화하거나 감사 로그에 저장하지 않습니다.</p>
            </div>
            <div className="call-videos">
              <video ref={remoteVideoRef} autoPlay playsInline aria-label="상대 영상" />
              <video ref={localVideoRef} autoPlay playsInline muted aria-label="내 영상" />
            </div>
            <label className="check">
              <input type="checkbox" checked={cameraEnabled}
                onChange={(event) => setCameraEnabled(event.target.checked)} disabled={callState !== "idle"} />
              카메라 사용 (끄면 마이크 통화)
            </label>
            <details>
              <summary>STUN/TURN 운영 설정</summary>
              <textarea value={iceServersJson} onChange={(event) => setIceServersJson(event.target.value)}
                disabled={callState !== "idle"} spellCheck={false} />
              <p className="muted">TURN 계정은 장기 고정 비밀번호 대신 서버에서 발급한 단기 자격증명을 사용하세요.</p>
            </details>
            <div className="call-actions">
              {incomingCall ? <>
                <button type="button" onClick={acceptCall}>통화 받기</button>
                <button type="button" className="secondary" onClick={() => setIncomingCall(null)}>거절</button>
              </> : callState === "idle"
                ? <button type="button" onClick={startCall} disabled={!communicationEnabled || chatScope !== "direct" || !chatTargetId}>통화 시작</button>
                : <button type="button" className="danger" onClick={() => void finishCall()}>통화 종료</button>}
              <strong>{incomingCall ? "수신 통화" : callState === "idle" ? "대기" : callState === "calling" ? "연결 중" : "보안 연결됨"}</strong>
            </div>
          </div>
        </section>
      )}
      {tab === "profile" && (
        <section className="card profile-card">
          <span className="eyebrow">이 기기에만 저장</span>
          <h2>내 정보</h2>
          <form className="stack" onSubmit={storeProfile}>
            <label>닉네임<input value={profile.nickname}
              onChange={(event) => setProfile({ ...profile, nickname: event.target.value })}
              placeholder="예: 아하친구" maxLength={24} required /></label>
            <label>이메일 (선택)<input type="email" value={profile.email}
              onChange={(event) => setProfile({ ...profile, email: event.target.value })}
              placeholder="기기 변경 안내용으로 추후 서버 연동" /></label>
            <button>저장</button>
          </form>
          <p className="muted">현재 이메일은 로그인이나 지갑 복구에 사용되지 않으며 서버로 전송하지 않습니다. 지갑 복구에는 반드시 12단어 SEED가 필요합니다.</p>
          <hr />
          <h2>보안 및 감사</h2>
          <label>사용하지 않을 때 자동 잠금
            <select value={autoLockMinutes}
              onChange={(event) => changeAutoLock(Number(event.target.value))}>
              <option value={5}>5분</option>
              <option value={15}>15분</option>
              <option value={30}>30분</option>
            </select>
          </label>
          <p className="muted">앱이 백그라운드로 이동하면 선택한 시간과 관계없이 즉시 잠깁니다. 친구·그룹 주소록은 지갑 키로 암호화해 이 기기에 저장합니다.</p>
          <hr />
          <h2>지갑 비밀번호 변경</h2>
          <form className="stack" onSubmit={changeWalletPassword}>
            <input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)}
              placeholder="현재 비밀번호" autoComplete="current-password" required />
            <input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)}
              placeholder="새 비밀번호(8자 이상)" autoComplete="new-password" minLength={8} required />
            <button>비밀번호 변경</button>
          </form>
          <hr />
          <details className="danger-zone"><summary>이 기기의 지갑 초기화</summary>
            <p className="warning">온체인 자산은 사라지지 않지만 백업이 없으면 다시 접근할 수 없습니다.</p>
            <input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)}
              placeholder="현재 비밀번호" autoComplete="current-password" />
            <input value={resetAddress} onChange={event => setResetAddress(event.target.value)}
              placeholder="확인을 위해 현재 0x 지갑 주소 전체 입력" spellCheck={false} />
            <button type="button" className="danger" onClick={() => void resetWallet()}
              disabled={!currentPassword || resetAddress.trim().toLowerCase() !== vault.address.toLowerCase()}>지갑 초기화</button>
          </details>
          <div className="actions">
            <button type="button" className="secondary" onClick={loadAuditEntries}>통화 감사 기록 보기</button>
            <button type="button" className="danger" onClick={clearAuditEntries}
              disabled={auditEntries.length === 0}>감사 기록 삭제</button>
          </div>
          {auditEntries.length > 0 && (
            <ul className="audit-list">
              {auditEntries.map((entry, index) => (
                <li key={`${entry.callId}-${entry.occurredAt}-${index}`}>
                  <b>{entry.event}</b>
                  <span>{new Date(entry.occurredAt).toLocaleString()}</span>
                  <small>통화 ID {entry.callId}</small>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {tab === "site" && (
        <section className="card site-card">
          <span className="eyebrow">IEUM OFFICIAL</span>
          <h2>aah.name</h2>
          <p>IEUM 소식과 웹 서비스를 별도 보안 창에서 확인합니다.</p>
          <div className="site-preview">
            <img className="logo" src={ieumOrbitLogo} alt="IEUM" />
            <div><b>IEUM 공식 사이트</b><small>https://aah.name</small></div>
          </div>
          <button onClick={openAahSite}>IEUM 사이트 열기</button>
          <h3>이음 탐색기 바로가기</h3>
          <div className="site-links">
            {IEUM_PAGES.map((page) => <button key={page.id} className="secondary" onClick={() => void openIeumPage(page.id, page.label)}><b>{page.label}</b><small>{page.hint}</small></button>)}
          </div>
          <p className="muted">웹사이트 창은 지갑의 개인키·SEED·서명 기능에 접근할 수 없습니다. 사이트 창을 닫아도 지갑은 계속 실행됩니다.</p>
        </section>
      )}
      {showOnboarding && (
        <div className="modal-backdrop">
          <section className="modal card" role="dialog" aria-modal="true" aria-label="처음 사용 안내">
            <span className="eyebrow">처음 오셨군요</span>
            <h2>어렵지 않게 시작해 볼게요</h2>
            <ol className="steps">
              <li><b>내 이름 정하기</b><span>친구가 알아보기 쉬운 닉네임을 써요.</span></li>
              <li><b>주소 공유하기</b><span>주소 복사나 QR로 안전하게 IEUM를 받아요.</span></li>
              <li><b>SEED 지키기</b><span>이메일로는 지갑을 복구할 수 없어요.</span></li>
            </ol>
            <form className="stack" onSubmit={storeProfile}>
              <input value={profile.nickname}
                onChange={(event) => setProfile({ ...profile, nickname: event.target.value })}
                placeholder="사용할 닉네임" maxLength={24} required autoFocus />
              <input type="email" value={profile.email}
                onChange={(event) => setProfile({ ...profile, email: event.target.value })}
                placeholder="이메일 (선택)" />
              <button>IEUM Wallet 시작하기</button>
            </form>
          </section>
        </div>
      )}
      {pendingTransfer && (
        <div className="modal-backdrop">
          <section className="modal card" role="dialog" aria-modal="true" aria-label="송금 최종 확인">
            <span className="eyebrow">마지막 확인</span>
            <h2>{pendingTransfer.amount} IEUM를 보낼까요?</h2>
            <dl>{pendingTransfer.name && <><dt>받는 이름</dt><dd><b>{pendingTransfer.name}</b></dd></>}<dt>받는 주소</dt><dd><code>{pendingTransfer.to}</code></dd><dt>예상 수수료</dt><dd>0.000000000000021 IEUM</dd></dl>
            <p className="warning">블록체인 송금은 전송 후 취소할 수 없습니다.</p>
            {message && <p className="modal-message" role="status">{message}</p>}
            <div className="actions"><button onClick={send} disabled={busy}>{busy ? "네트워크에 제출 중…" : "확인하고 보내기"}</button><button className="secondary" onClick={() => setPendingTransfer(null)} disabled={busy}>취소</button></div>
          </section>
        </div>
      )}
      <VersionStatus status={updateStatus} busy={updateBusy} onCheck={() => void checkUpdate()} onInstall={() => void installUpdate()} />
      {message && <div className="toast">{message}</div>}
    </main>
  );
}

function VersionStatus({ status, busy, onCheck, onInstall }: {
  status: WalletUpdateStatus;
  busy: boolean;
  onCheck: () => void;
  onInstall: () => void;
}) {
  return (
    <footer className="app-version">
      <span>현재 버전 <b>v{status.currentVersion}</b></span>
      <span>최신 버전 <b>{status.latestVersion ? `v${status.latestVersion}` : "확인 중"}</b></span>
      <button className={status.updateAvailable ? "update-ready" : ""}
        disabled={busy} onClick={status.updateAvailable ? onInstall : onCheck}>
        {busy ? "확인 중…" : status.updateAvailable ? "업데이트 설치" : "업데이트 확인"}
      </button>
      <small>Mainnet {CHAIN_ID}</small>
    </footer>
  );
}

function LanguageSelect({ language }: { language: Language }) {
  return <label className="language-select" aria-label="Language"><span className="sr-only">Language</span><select value={language} onChange={event => setLanguage(event.target.value as Language)}><option value="ko">한국어</option><option value="en">English</option></select></label>;
}
