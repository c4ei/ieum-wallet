// 지갑 1.0.6.0 의 ieum1 계약 호출(sendPqContract)과 같은 순서로 공증 한 건을 보냅니다. 시험용 계정만 씁니다.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { Mnemonic, randomBytes, sha256, toQuantity } from "ethers";
import { pqAccountFromMnemonic, pqEvmAddress, signPqEvmCall } from "./src/pq";
import { ATTEST_CONTRACT, attestationsByAttester, notarizeTx, uidFromReceipt } from "./src/services";

const [cmd, keyFile, rpcUrl] = process.argv.slice(2);
if (!existsSync(keyFile)) writeFileSync(keyFile, Mnemonic.fromEntropy(randomBytes(16)).phrase + "\n", { mode: 0o600 });
const account = pqAccountFromMnemonic(readFileSync(keyFile, "utf8").trim());
const alias = pqEvmAddress(account.address);
if (cmd === "address") { console.log(account.address); process.exit(0); }

let id = 0;
async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  const body = await res.json() as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}
const big = (hex: string) => BigInt(hex);

console.log(`ieum1 : ${account.address}\n별칭  : ${alias}`);
const info = await rpc<{ pqEvmActive: boolean }>("ieum_pqEvmAddress", [account.address]);
if (!info.pqEvmActive) throw new Error("노드에서 v11(pq-evm)이 아직 켜지지 않았습니다.");
if ((await rpc<string>("eth_getCode", [ATTEST_CONTRACT, "latest"])).length <= 2) throw new Error(`공증 계약 ${ATTEST_CONTRACT} 에 코드가 없습니다.`);
console.log(`공증 계약: ${ATTEST_CONTRACT}`);
const fileHash = sha256(randomBytes(32));
const tx = notarizeTx(fileHash);
const [latest, pending, bal, aliasBal] = await Promise.all([
  rpc<string>("eth_getTransactionCount", [account.address, "latest"]),
  rpc<string>("eth_getTransactionCount", [account.address, "pending"]),
  rpc<string>("eth_getBalance", [account.address, "latest"]),
  rpc<string>("eth_getBalance", [alias, "latest"])
]);
if (big(latest) !== big(pending)) throw new Error("처리 중인 거래가 있습니다. 잠시 뒤 다시 하세요.");
const estimate = big(await rpc<string>("eth_estimateGas", [{ from: alias, to: tx.to, data: tx.data, value: toQuantity(tx.value) }]));
const gasLimit = (estimate * 12n) / 10n + 10_000n;
console.log(`잔액 ${big(bal) + big(aliasBal)} wei, 예상 가스 ${estimate}, gasLimit ${gasLimit}`);
if (big(bal) + big(aliasBal) < gasLimit) throw new Error("ieum1 잔액이 수수료보다 적습니다.");
const signed = signPqEvmCall(account, tx.to, tx.value, tx.data, gasLimit, 1n, big(pending));
const hash = await rpc<string>("ieum_sendSignedTransaction", [signed]);
console.log(`제출 ${hash}\n파일 지문(임의) ${fileHash}`);
let receipt: { status?: string; gasUsed?: string; logs?: { address: string; topics: string[] }[] } | null = null;
for (let i = 0; i < 30 && !receipt; i++) { await new Promise(r => setTimeout(r, 2000)); receipt = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null) as typeof receipt; }
if (!receipt) throw new Error("60초 안에 확정되지 않았습니다.");
console.log(`영수증 status=${receipt.status} gasUsed=${receipt.gasUsed ? big(receipt.gasUsed) : "?"}`);
if (receipt.status !== "0x1") throw new Error("계약 실행이 실패했습니다.");
const uid = uidFromReceipt(receipt.logs ?? []);
const mine = await attestationsByAttester((to, data) => rpc<string>("eth_call", [{ to, data }, "latest"]), alias);
const recorded = mine.items.some(a => a.uid === uid && a.attester.toLowerCase() === alias.toLowerCase() && a.dataHash.toLowerCase() === fileHash.toLowerCase());
console.log(`증명 번호 ${uid ?? "없음"}\n별칭 주소 공증 목록 ${mine.total}건, 이번 기록 확인: ${recorded ? "예" : "아니오"}`);
if (!uid || !recorded) throw new Error("공증 기록을 확인하지 못했습니다.");
console.log("== ieum1 계약 호출(공증) 정상 ==");
