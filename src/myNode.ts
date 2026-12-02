import { formatEther } from "ethers";
import { rpcCall } from "./rpc";

// Normal 지갑의 내장 Core는 항상 이 주소에서 RPC를 엽니다.
export const LOCAL_CORE_RPC = "http://127.0.0.1:8989";

export interface LocalNodeStatus {
  version: string;
  height: number;
  peers: number;
  syncing: boolean;
  uptimeSeconds: number;
  reachability?: "public" | "private" | "unknown";
  publicAddress?: string | null;
  rewardAddress?: string | null;
}

export interface AccrualStatus {
  active: boolean;
  locked: string;
  bond: string;
  bondRequired: string;
  remaining: string;
  bonded: boolean;
  dailyCap: string;
  minimumDaysToBond: number;
  todayUsed: string;
  expiresAfterEpoch?: number | null;
}

export interface PeerInfo {
  peerId: string;
  remoteIp?: string | null;
  direction?: string | null;
  connectedSeconds: number;
}

export const REWARD_EPOCH_MS = 24 * 60 * 60 * 1000;
// 소멸 예정일이 이 기간 안이면 경고합니다.
export const EXPIRY_WARNING_DAYS = 7;

export interface MyNodeView {
  reachabilityLabel: string;
  reachabilityTone: "online" | "warning" | "muted";
  guidance: string | null;
  bondPercent: number;
  locked: string;
  bond: string;
  bondRequired: string;
  todayUsed: string;
  dailyCap: string;
  daysToBond: number;
  expiresAt: Date | null;
  expiryWarning: boolean;
}

export function describeReachability(status?: string): Pick<MyNodeView, "reachabilityLabel" | "reachabilityTone" | "guidance"> {
  if (status === "public") return { reachabilityLabel: "공개 노드", reachabilityTone: "online", guidance: null };
  if (status === "private") {
    return {
      reachabilityLabel: "외부 접속 불가",
      reachabilityTone: "warning",
      guidance: "공유기에서 UDP 7001 포트를 이 PC로 열어 주면 다른 노드가 접속할 수 있어 보상 대상이 됩니다."
    };
  }
  if (status === "unknown") {
    return { reachabilityLabel: "확인 중", reachabilityTone: "muted", guidance: "다른 노드가 접속을 시험하는 중입니다. 몇 분 뒤 다시 확인하세요." };
  }
  // 1.0.19.0 이전 Core는 접근성 정보를 주지 않습니다.
  return { reachabilityLabel: "알 수 없음", reachabilityTone: "muted", guidance: "내장 Core가 오래된 버전입니다. 지갑을 최신으로 업데이트하세요." };
}

// 적립은 expiresAfterEpoch 다음 날(UTC 0시)부터 소멸합니다.
export function accrualExpiry(expiresAfterEpoch: number | null | undefined, now = Date.now()) {
  if (expiresAfterEpoch === null || expiresAfterEpoch === undefined) return { expiresAt: null, expiryWarning: false };
  const expiresAt = new Date((expiresAfterEpoch + 1) * REWARD_EPOCH_MS);
  return { expiresAt, expiryWarning: expiresAt.getTime() - now <= EXPIRY_WARNING_DAYS * REWARD_EPOCH_MS };
}

export function formatDuration(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}일 ${hours}시간`;
  if (hours > 0) return `${hours}시간 ${minutes}분`;
  return `${minutes}분`;
}

export function shortId(value: string): string {
  return value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value;
}

export function bondPercent(bond: bigint, required: bigint): number {
  if (required <= 0n) return 100;
  if (bond >= required) return 100;
  return Number((bond * 1000n) / required) / 10;
}

export function buildMyNodeView(node: LocalNodeStatus, accrual: AccrualStatus | null, now = Date.now()): MyNodeView {
  const bond = accrual ? BigInt(accrual.bond) : 0n;
  const required = accrual ? BigInt(accrual.bondRequired) : 0n;
  const amount = (value?: string) => (value ? formatEther(BigInt(value)) : "0.0");
  return {
    ...describeReachability(node.reachability),
    bondPercent: accrual ? bondPercent(bond, required) : 0,
    locked: amount(accrual?.locked),
    bond: amount(accrual?.bond),
    bondRequired: amount(accrual?.bondRequired),
    todayUsed: amount(accrual?.todayUsed),
    dailyCap: amount(accrual?.dailyCap),
    daysToBond: accrual?.minimumDaysToBond ?? 0,
    ...accrualExpiry(accrual && BigInt(accrual.locked) > 0n ? accrual.expiresAfterEpoch : null, now)
  };
}

export async function loadMyNode(): Promise<{ node: LocalNodeStatus; accrual: AccrualStatus | null; peers: PeerInfo[] }> {
  const [node, peerInfo] = await Promise.all([
    rpcCall<LocalNodeStatus>(LOCAL_CORE_RPC, "ieum_nodeStatus", []),
    rpcCall<{ peers?: PeerInfo[] }>(LOCAL_CORE_RPC, "ieum_peerInfo", []).catch(() => ({ peers: [] }))
  ]);
  const accrual = node.rewardAddress
    ? await rpcCall<AccrualStatus>(LOCAL_CORE_RPC, "ieum_accrualStatus", [node.rewardAddress])
    : null;
  return { node, accrual, peers: Array.isArray(peerInfo.peers) ? peerInfo.peers : [] };
}
