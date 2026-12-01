import { Interface, ZeroAddress, formatEther, getAddress, id as keccakText, isAddress, parseEther } from "ethers";

// 이음 서비스(파일 공증·안전거래) 계약. 조회는 지갑이 Chain ID·genesis 를 검증한 RPC 로 eth_call 만 합니다.
export const ATTEST_CONTRACT = "0x75c78722190b99500578f981f8c7cf566D2411Bb";
export const ESCROW_CONTRACT = "0x6A9DE349417f0a4A3E0a51CcB0cC0db1d249687E";
/** 운영팀 중재 지갑(분쟁 판정용). 서버 지급 지갑과 다른 지갑입니다. */
export const TEAM_ARBITER = "0xDca753bB59C0c23c7A490580DDB127eb723dEa33";
export const FILE_SCHEMA = keccakText("ieum.file.v1");
export const HASH_PATTERN = /^0x[0-9a-f]{64}$/i;
export const MAX_FILE_BYTES = 200 * 1024 * 1024;
export const ESCROW_DAYS = [3, 7, 14, 30] as const;
const DAY = 86_400;
const MAX_TITLE_BYTES = 80;
const LIST_LIMIT = 50;

export const attest = new Interface([
  "function notarize(bytes32 fileHash) returns (bytes32)",
  "function revoke(bytes32 uid)",
  "function get(bytes32 uid) view returns ((bytes32 schema, address attester, address subject, bytes32 dataHash, uint64 time, uint64 expires, uint64 revokedAt))",
  "function byHash(bytes32 dataHash, uint256 start, uint256 limit) view returns (bytes32[], uint256)",
  "function byAttester(address who, uint256 start, uint256 limit) view returns (bytes32[], uint256)",
  "function issuerLabel(address) view returns (string)",
  "event Attested(bytes32 indexed uid, bytes32 indexed schema, address indexed attester, address subject, bytes32 dataHash, uint64 expires)",
  "error NotFound()", "error EmptyHash()", "error NotAttester()", "error AlreadyRevoked()"
]);

const DEAL = "(address buyer, address seller, address arbiter, uint64 created, uint64 deadline, uint64 closed, uint8 state, uint256 amount, uint256 toSeller, string title)";
export const escrow = new Interface([
  "function create(address seller, address arbiter, uint64 duration, string title) payable returns (uint256)",
  "function release(uint256 id)", "function refund(uint256 id)", "function claim(uint256 id)", "function dispute(uint256 id)",
  "function resolve(uint256 id, uint256 toSeller)", "function extend(uint256 id, uint64 more)", "function withdraw()",
  `function get(uint256 id) view returns (${DEAL})`,
  `function dealsOf(address who, uint256 start, uint256 limit) view returns (uint256[], ${DEAL}[], uint256)`,
  "function pending(address) view returns (uint256)",
  "event Created(uint256 indexed id, address indexed buyer, address indexed seller, address arbiter, uint256 amount, uint64 deadline, string title)",
  "error NoValue()", "error BadParty()", "error BadDuration()", "error TitleTooLong()", "error NotFound()", "error NotAllowed()",
  "error WrongState()", "error TooEarly()", "error TooLate()", "error BadAmount()", "error NothingToWithdraw()", "error TransferFailed()"
]);

export type EthCall = (to: string, data: string) => Promise<string>;
export interface ContractTx { to: string; data: string; value: bigint; }

const ERRORS: Record<string, string> = {
  NotFound: "기록을 찾을 수 없습니다.",
  EmptyHash: "파일 지문이 비어 있습니다.",
  NotAttester: "공증한 지갑만 철회할 수 있습니다.",
  AlreadyRevoked: "이미 철회된 공증입니다.",
  NoValue: "맡길 금액을 입력해 주세요.",
  BadParty: "판매자·중재자 지갑을 다시 확인해 주세요. 내 지갑이나 같은 지갑은 쓸 수 없습니다.",
  BadDuration: "기한이 올바르지 않습니다.",
  TitleTooLong: "거래 제목이 너무 깁니다.",
  NotAllowed: "이 지갑으로는 할 수 없는 작업입니다.",
  WrongState: "이미 끝났거나 지금 상태에서는 할 수 없습니다. 새로고침해 주세요.",
  TooEarly: "아직 구매확정 기한 전입니다.",
  TooLate: "구매확정 기한이 지나 분쟁을 신청할 수 없습니다.",
  BadAmount: "금액이 맡긴 돈보다 큽니다.",
  NothingToWithdraw: "찾을 보관금이 없습니다.",
  TransferFailed: "송금에 실패했습니다."
};

/** RPC 오류에 담긴 계약 revert 데이터를 사람이 읽는 문장으로 바꿉니다. */
export function explainRevert(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const data = text.match(/\((0x[0-9a-f]{8}(?:[0-9a-f]{64})*)\)\s*$/i)?.[1];
  if (data) {
    for (const iface of [escrow, attest]) {
      try {
        const name = iface.parseError(data)?.name;
        if (name && ERRORS[name]) return ERRORS[name];
      } catch { /* 다른 계약의 오류 */ }
    }
  }
  return text;
}

// ---------- 파일 공증 ----------
export async function fileFingerprint(file: Blob): Promise<string> {
  if (file.size > MAX_FILE_BYTES) throw new Error("파일이 너무 큽니다. 최대 200MB까지 공증할 수 있습니다.");
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return `0x${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export interface Attestation {
  uid: string;
  isFile: boolean;
  attester: string;
  issuer: string | null;
  dataHash: string;
  time: number;
  revoked: boolean;
  valid: boolean;
}

export async function getAttestation(ethCall: EthCall, uid: string, labels = new Map<string, string>()): Promise<Attestation | null> {
  let a;
  try {
    [a] = attest.decodeFunctionResult("get", await ethCall(ATTEST_CONTRACT, attest.encodeFunctionData("get", [uid])));
  } catch (error) {
    if (/NotFound|revert|execution/i.test(String(error))) return null;
    throw error;
  }
  const attester = getAddress(a.attester);
  if (!labels.has(attester)) {
    const [label] = attest.decodeFunctionResult("issuerLabel", await ethCall(ATTEST_CONTRACT, attest.encodeFunctionData("issuerLabel", [attester])));
    labels.set(attester, String(label));
  }
  const expires = Number(a.expires), revoked = Number(a.revokedAt) > 0;
  return {
    uid: uid.toLowerCase(), isFile: a.schema === FILE_SCHEMA, attester, issuer: labels.get(attester) || null,
    dataHash: a.dataHash, time: Number(a.time), revoked, valid: !revoked && (!expires || expires > Date.now() / 1000)
  };
}

async function attestList(ethCall: EthCall, fn: "byHash" | "byAttester", key: string) {
  const [uids, total] = attest.decodeFunctionResult(fn, await ethCall(ATTEST_CONTRACT, attest.encodeFunctionData(fn, [key, 0, LIST_LIMIT])));
  const labels = new Map<string, string>(), items: Attestation[] = [];
  for (const uid of uids as string[]) {
    const item = await getAttestation(ethCall, uid, labels);
    if (item) items.push(item);
  }
  return { total: Number(total), items };
}
export const attestationsByHash = (ethCall: EthCall, hash: string) => attestList(ethCall, "byHash", hash);
export const attestationsByAttester = (ethCall: EthCall, address: string) => attestList(ethCall, "byAttester", getAddress(address));

export function notarizeTx(fileHash: string): ContractTx {
  if (!HASH_PATTERN.test(fileHash)) throw new Error("파일 지문이 올바르지 않습니다.");
  return { to: ATTEST_CONTRACT, data: attest.encodeFunctionData("notarize", [fileHash]), value: 0n };
}
export function revokeTx(uid: string): ContractTx {
  if (!HASH_PATTERN.test(uid)) throw new Error("증명 번호가 올바르지 않습니다.");
  return { to: ATTEST_CONTRACT, data: attest.encodeFunctionData("revoke", [uid]), value: 0n };
}
/** 공증 영수증에서 증명 번호(Attested 이벤트 uid)를 꺼냅니다. */
export function uidFromReceipt(logs: { address: string; topics: string[] }[]): string | null {
  const log = logs.find((l) => l.address.toLowerCase() === ATTEST_CONTRACT.toLowerCase() && l.topics[0] === attest.getEvent("Attested")!.topicHash);
  return log?.topics[1] ?? null;
}

// ---------- 안전거래 ----------
export type DealState = "funded" | "disputed" | "released" | "refunded" | "resolved";
const STATES: DealState[] = ["funded", "funded", "disputed", "released", "refunded", "resolved"];
export const DEAL_STATE_LABELS: Record<DealState, string> = {
  funded: "대금 보관 중", disputed: "분쟁 중", released: "구매확정", refunded: "환불됨", resolved: "중재 완료"
};

export interface Deal {
  id: number;
  state: DealState;
  buyer: string;
  seller: string;
  arbiter: string | null;
  amountWei: bigint;
  toSellerWei: bigint;
  title: string;
  created: number;
  deadline: number;
  closed: number;
  open: boolean;
  claimable: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function shapeDeal(id: bigint | number, d: any, now = Date.now() / 1000): Deal {
  const state = STATES[Number(d.state)] ?? "funded", deadline = Number(d.deadline);
  const open = state === "funded" || state === "disputed";
  return {
    id: Number(id), state, buyer: getAddress(d.buyer), seller: getAddress(d.seller),
    arbiter: d.arbiter === ZeroAddress ? null : getAddress(d.arbiter),
    amountWei: BigInt(d.amount), toSellerWei: BigInt(d.toSeller), title: String(d.title),
    created: Number(d.created), deadline, closed: Number(d.closed), open,
    claimable: state === "funded" && deadline <= now
  };
}

export async function getDeal(ethCall: EthCall, id: number): Promise<Deal | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  try {
    const [d] = escrow.decodeFunctionResult("get", await ethCall(ESCROW_CONTRACT, escrow.encodeFunctionData("get", [id])));
    return shapeDeal(id, d);
  } catch (error) {
    if (/NotFound|revert|execution/i.test(String(error))) return null;
    throw error;
  }
}

export async function dealsOf(ethCall: EthCall, address: string) {
  const [ids, items, total] = escrow.decodeFunctionResult("dealsOf", await ethCall(ESCROW_CONTRACT, escrow.encodeFunctionData("dealsOf", [getAddress(address), 0, LIST_LIMIT])));
  const [pending] = escrow.decodeFunctionResult("pending", await ethCall(ESCROW_CONTRACT, escrow.encodeFunctionData("pending", [getAddress(address)])));
  return { total: Number(total), pendingWei: BigInt(pending), items: (items as unknown[]).map((d, i) => shapeDeal((ids as bigint[])[i], d)) };
}

function parseAmount(value: string, label: string): bigint {
  const text = value.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,18})?$/.test(text)) throw new Error(`${label}을(를) 숫자로 입력해 주세요.`);
  return parseEther(text);
}

export interface CreateDealInput { seller: string; arbiter: string | null; from: string; days: number; title: string; amount: string; }
export function createDealTx({ seller, arbiter, from, days, title, amount }: CreateDealInput): ContractTx {
  if (!isAddress(seller)) throw new Error("판매자 지갑 주소가 올바르지 않습니다.");
  if (arbiter && !isAddress(arbiter)) throw new Error("중재자 지갑 주소가 올바르지 않습니다.");
  const s = getAddress(seller), a = arbiter ? getAddress(arbiter) : ZeroAddress, f = getAddress(from);
  if (s === f) throw new Error("판매자 주소가 내 지갑과 같습니다. 상대방 주소를 넣어 주세요.");
  if (a !== ZeroAddress && (a === s || a === f)) throw new Error("중재자는 구매자·판매자가 아닌 다른 지갑이어야 합니다.");
  if (!(ESCROW_DAYS as readonly number[]).includes(days)) throw new Error("구매확정 기한을 골라 주세요.");
  const t = title.trim();
  if (!t) throw new Error("무엇을 거래하는지 짧게 적어 주세요.");
  if (new TextEncoder().encode(t).length > MAX_TITLE_BYTES) throw new Error("거래 제목이 너무 깁니다. (한글 약 26자까지)");
  const value = parseAmount(amount, "맡길 금액");
  if (value <= 0n) throw new Error("맡길 금액은 0보다 커야 합니다.");
  return { to: ESCROW_CONTRACT, data: escrow.encodeFunctionData("create", [s, a, days * DAY, t]), value };
}

export type DealAction = "release" | "refund" | "claim" | "dispute" | "extend" | "resolve" | "withdraw";
export function dealActionTx(action: DealAction, id?: number, extra?: { days?: number; toSeller?: string; amountWei?: bigint }): ContractTx {
  const tx = (data: string): ContractTx => ({ to: ESCROW_CONTRACT, data, value: 0n });
  if (action === "withdraw") return tx(escrow.encodeFunctionData("withdraw", []));
  if (!id || !Number.isSafeInteger(id) || id < 1) throw new Error("거래 번호가 올바르지 않습니다.");
  if (action === "extend") {
    if (!(ESCROW_DAYS as readonly number[]).includes(extra?.days ?? 0)) throw new Error("늘릴 기간을 골라 주세요.");
    return tx(escrow.encodeFunctionData("extend", [id, extra!.days! * DAY]));
  }
  if (action === "resolve") {
    const toSeller = parseAmount(extra?.toSeller ?? "", "판매자 몫");
    if (extra?.amountWei !== undefined && toSeller > extra.amountWei) throw new Error("판매자 몫은 맡긴 금액보다 클 수 없습니다.");
    return tx(escrow.encodeFunctionData("resolve", [id, toSeller]));
  }
  return tx(escrow.encodeFunctionData(action, [id]));
}

export function dealIdFromReceipt(logs: { address: string; topics: string[] }[]): number | null {
  const log = logs.find((l) => l.address.toLowerCase() === ESCROW_CONTRACT.toLowerCase() && l.topics[0] === escrow.getEvent("Created")!.topicHash);
  return log ? Number(BigInt(log.topics[1])) : null;
}

export type DealRole = "buyer" | "seller" | "arbiter" | null;
export function dealRole(deal: Deal, me: string): DealRole {
  const m = me.toLowerCase();
  return deal.buyer.toLowerCase() === m ? "buyer" : deal.seller.toLowerCase() === m ? "seller" : deal.arbiter?.toLowerCase() === m ? "arbiter" : null;
}

/** 지금 이 지갑이 누를 수 있는 버튼. 계약 규칙과 같게 유지합니다. */
export function availableActions(deal: Deal, me: string): DealAction[] {
  if (!deal.open) return [];
  const role = dealRole(deal, me);
  if (role === "buyer") return ["release", ...(deal.state === "funded" && deal.arbiter && !deal.claimable ? ["dispute" as const] : [])];
  if (role === "seller") return [...(deal.claimable ? ["claim" as const] : []), "refund", ...(deal.state === "funded" ? ["extend" as const] : [])];
  if (role === "arbiter" && deal.state === "disputed") return ["resolve"];
  return [];
}

export const ieum = (wei: bigint) => `${Number(formatEther(wei)).toLocaleString("ko-KR", { maximumFractionDigits: 6 })} IEUM`;
