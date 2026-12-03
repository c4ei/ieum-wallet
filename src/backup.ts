import { concat, hexlify, sha256, toUtf8Bytes, type Wallet } from "ethers";

// 내 파일 백업(Normal 지갑 전용). 암호화·전송은 내장 Core가 하고, 지갑은 키·계약 거래만 맡습니다.
export const STORAGE_SYSTEM_ADDRESS = "0x0000000000000000000000000000000000021004";
export const GIB = 1n << 30n;
export const IEUM = 10n ** 18n;
export const PRICE_PER_GIB_DAY = IEUM / 3000n;
export const REPLICAS = 3;
export const REFUND_GRACE_SECONDS = 2 * 86_400;
export const MAX_DAYS = 3650;

export interface StorageProvider {
  capacity_gib: number;
  network_group: string;
  bond: string;
  used_bytes: number;
}

export interface StorageDeal {
  owner: string;
  merkle_root: string;
  size_bytes: number;
  replicas: string[];
  start_at: number;
  end_at: number;
  escrow: string;
}

export interface StorageMarket {
  active: boolean;
  requiredBond: string;
  providers: Record<string, StorageProvider>;
  deals: Record<string, StorageDeal>;
}

export interface LocalFile { name: string; plain_size: number; size_bytes: number; prepared_at: number; }

export interface TransferJob {
  id: string;
  root: string;
  chunkCount: number;
  received: number;
  state: "running" | "done" | "failed";
  detail?: string | null;
  replicas: { address: string; done: number; failed: boolean; lastError?: string | null }[];
}

export interface Transfers { jobs: TransferJob[]; localFiles: Record<string, LocalFile>; }

// 같은 SEED면 어느 PC에서도 같은 키가 나와 다른 PC에서도 복원할 수 있습니다. 개인키 자체는 Core로 보내지 않습니다.
export function storageMasterKey(privateKey: string): string {
  return sha256(concat([toUtf8Bytes("ieum-storage-master-v1:"), privateKey])).slice(2);
}

export function storageKeyFor(wallet: Wallet): string {
  return storageMasterKey(wallet.privateKey);
}

// 체인과 같은 계산: GiB 올림 × 일수 × (1/3000 IEUM) × 3곳.
export function storagePrice(sizeBytes: number, days: number): bigint {
  const gib = (BigInt(sizeBytes) + GIB - 1n) / GIB;
  return gib * BigInt(days) * PRICE_PER_GIB_DAY * BigInt(REPLICAS);
}

/** 서로 다른 네트워크 대역에서, 담보·남은 용량이 충분한 덜 바쁜 제공자 3곳을 고릅니다. */
export function pickProviders(market: StorageMarket, sizeBytes: number, owner: string): string[] {
  const required = BigInt(market.requiredBond);
  const me = owner.toLowerCase();
  const candidates = Object.entries(market.providers)
    .filter(([address, provider]) =>
      address.toLowerCase() !== me
      && BigInt(provider.bond) >= required
      && BigInt(provider.capacity_gib) * GIB - BigInt(provider.used_bytes) >= BigInt(sizeBytes))
    .sort(([a, left], [b, right]) => left.used_bytes - right.used_bytes || a.localeCompare(b));
  const groups = new Set<string>();
  const chosen: string[] = [];
  for (const [address, provider] of candidates) {
    if (groups.has(provider.network_group)) continue;
    groups.add(provider.network_group);
    chosen.push(address);
    if (chosen.length === REPLICAS) return chosen;
  }
  throw new Error(`조건에 맞는 제공자가 ${chosen.length}곳뿐입니다(서로 다른 네트워크 3곳 필요).`);
}

export function dealCalldata(root: string, sizeBytes: number, days: number, replicas: string[]): string {
  if (!/^[0-9a-f]{64}$/.test(root)) throw new Error("root 형식이 잘못됐습니다.");
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw new Error(`기간은 1~${MAX_DAYS}일이어야 합니다.`);
  if (replicas.length !== REPLICAS) throw new Error("제공자는 3곳이어야 합니다.");
  return hexlify(toUtf8Bytes(`storage-deal:${root}:${sizeBytes}:${days}:${replicas.join(",")}`));
}

export function refundCalldata(dealId: string): string {
  return hexlify(toUtf8Bytes(`storage-refund:${dealId}`));
}

export function refundableAt(deal: StorageDeal): number {
  return deal.end_at + REFUND_GRACE_SECONDS;
}

/** 방금 만든 계약을 찾습니다. 같은 root가 여러 번이면 가장 최근 것. */
export function findDeal(market: StorageMarket, owner: string, root: string): [string, StorageDeal] | null {
  const me = owner.toLowerCase();
  const found = Object.entries(market.deals)
    .filter(([, deal]) => deal.owner.toLowerCase() === me && deal.merkle_root === root)
    .sort(([, a], [, b]) => b.start_at - a.start_at);
  return found[0] ?? null;
}

export function myDeals(market: StorageMarket, owner: string): [string, StorageDeal][] {
  const me = owner.toLowerCase();
  return Object.entries(market.deals)
    .filter(([, deal]) => deal.owner.toLowerCase() === me)
    .sort(([, a], [, b]) => b.start_at - a.start_at);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function describeJob(job: TransferJob): string {
  const kind = job.id.startsWith("upload:") ? "올리기" : job.id.startsWith("restore:") ? "복원" : "복구";
  if (job.state === "failed") return `${kind} 실패: ${job.detail ?? "알 수 없는 오류"}`;
  if (job.state === "done") return `${kind} 완료: ${job.detail ?? ""}`;
  if (job.id.startsWith("upload:")) {
    const done = job.replicas.reduce((sum, replica) => sum + Math.min(replica.done, job.chunkCount), 0);
    const total = Math.max(1, job.chunkCount * job.replicas.length);
    return `${kind} 중 ${Math.floor((done * 100) / total)}%`;
  }
  return `${kind} 중 ${Math.floor((job.received * 100) / Math.max(1, job.chunkCount))}%`;
}
