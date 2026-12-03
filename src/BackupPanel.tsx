import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { formatEther, type Wallet } from "ethers";
import { rpcCall } from "./rpc";
import { LOCAL_CORE_RPC } from "./myNode";
import type { ContractTx } from "./services";
import type { SentContract } from "./ServicesPanel";
import {
  STORAGE_SYSTEM_ADDRESS, dealCalldata, describeJob, findDeal, formatBytes, myDeals, pickProviders, refundCalldata,
  refundableAt, storageKeyFor, storagePrice, type StorageMarket, type Transfers
} from "./backup";

const core = <T,>(method: string, params: unknown[] = []) => rpcCall<T>(LOCAL_CORE_RPC, method, params);
const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
const date = (sec: number) => new Date(sec * 1000).toLocaleDateString("ko-KR");
const short = (value: string) => `${value.slice(0, 8)}…${value.slice(-6)}`;

interface Prepared { root: string; sizeBytes: number; name: string; }
interface Props {
  wallet: Wallet | null;
  address: string;
  ready: boolean;
  sendContract: (tx: ContractTx, label: string) => Promise<SentContract>;
}

// 파일은 이 PC에서 암호화된 뒤 서로 다른 네트워크의 제공자 3곳에 나눠 보관됩니다.
export default function BackupPanel({ wallet, address, ready, sendContract }: Props) {
  const [market, setMarket] = useState<StorageMarket | null>(null);
  const [transfers, setTransfers] = useState<Transfers>({ jobs: [], localFiles: {} });
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const [days, setDays] = useState(30);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [confirming, setConfirming] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [nextMarket, nextTransfers] = await Promise.all([
        core<StorageMarket>("ieum_storageMarket"),
        core<Transfers>("ieum_storageTransfers")
      ]);
      setMarket(nextMarket);
      setTransfers(nextTransfers);
    } catch (reason) {
      setNote(`내장 Core에서 백업 정보를 읽지 못했습니다(Core 업데이트가 필요할 수 있습니다): ${String(reason)}`);
    }
  }, []);

  const running = transfers.jobs.some((job) => job.state === "running");
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), running ? 3_000 : 20_000);
    return () => window.clearInterval(timer);
  }, [refresh, running]);

  async function run(task: () => Promise<void>) {
    setWorking(true);
    try { await task(); } catch (reason) { setNote(reason instanceof Error ? reason.message : String(reason)); } finally {
      setWorking(false);
      void refresh();
    }
  }

  const chooseFile = () => run(async () => {
    if (!wallet) throw new Error("지갑 잠금을 먼저 해제해 주세요.");
    const path = await invoke<string | null>("pick_backup_file");
    if (!path) return;
    setPrepared(null);
    setConfirming(false);
    setNote("이 PC에서 파일을 암호화하고 있습니다…");
    const { ticket } = await core<{ ticket: string }>("ieum_storagePrepare", [path, storageKeyFor(wallet)]);
    for (;;) {
      const status = await core<{ state: string; root?: string; sizeBytes?: number; error?: string }>("ieum_storagePrepareStatus", [ticket]);
      if (status.state === "done" && status.root && status.sizeBytes) {
        setPrepared({ root: status.root, sizeBytes: status.sizeBytes, name: path.split(/[\\/]/).pop() ?? path });
        setNote("암호화를 마쳤습니다. 보관 기간을 정하고 계약하세요.");
        return;
      }
      if (status.state === "failed") throw new Error(`암호화 실패: ${status.error ?? ""}`);
      await sleep(700);
    }
  });

  const contractAndUpload = () => run(async () => {
    if (!prepared || !market) return;
    const replicas = pickProviders(market, prepared.sizeBytes, address);
    const price = storagePrice(prepared.sizeBytes, days);
    await sendContract({
      to: STORAGE_SYSTEM_ADDRESS,
      data: dealCalldata(prepared.root, prepared.sizeBytes, days, replicas),
      value: price
    }, "파일 보관 계약");
    setConfirming(false);
    setNote("계약이 확정됐습니다. 내장 Core가 계약을 확인하면 올리기를 시작합니다…");
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const found = findDeal(await core<StorageMarket>("ieum_storageMarket", [address]), address, prepared.root);
      if (found) {
        await core("ieum_storageUpload", [found[0]]);
        setPrepared(null);
        setNote("올리기를 시작했습니다. 아래에서 진행 상황을 볼 수 있습니다.");
        return;
      }
      await sleep(2_000);
    }
    throw new Error("내장 Core가 아직 계약을 모릅니다. 잠시 뒤 목록에서 다시 올리기를 누르세요.");
  });

  const restore = (dealId: string) => run(async () => {
    if (!wallet) throw new Error("지갑 잠금을 먼저 해제해 주세요.");
    const folder = await invoke<string | null>("pick_restore_folder");
    if (!folder) return;
    await core("ieum_storageRestore", [dealId, storageKeyFor(wallet), folder]);
    setNote("복원을 시작했습니다. 끝나면 고른 폴더에 원래 이름으로 저장됩니다.");
  });

  const upload = (dealId: string) => run(async () => {
    await core("ieum_storageUpload", [dealId]);
    setNote("올리기를 다시 시작했습니다.");
  });

  const refund = (dealId: string) => run(async () => {
    await sendContract({ to: STORAGE_SYSTEM_ADDRESS, data: refundCalldata(dealId), value: 0n }, "보관 계약 정산·환불");
  });

  const forget = (root: string) => run(async () => {
    await core("ieum_storageForgetLocal", [root]);
    setNote("이 PC에 남아 있던 암호화 조각을 지웠습니다(제공자 보관본은 그대로입니다).");
  });

  const deals = market ? myDeals(market, address) : [];
  const now = Date.now() / 1000;
  const price = prepared ? storagePrice(prepared.sizeBytes, days) : 0n;

  return (
    <section className="card my-node backup-panel">
      <span className="eyebrow">Normal 지갑 전용 · 베타</span>
      <h2>내 파일 백업</h2>
      <p>파일은 이 PC에서 암호화된 뒤 서로 다른 네트워크의 제공자 3곳에 보관됩니다. 제공자는 내용을 볼 수 없고,
        같은 SEED로 연 지갑이면 다른 PC에서도 복원할 수 있습니다.</p>
      {market && !market.active && <p className="muted">아직 네트워크에서 파일 보관 기능이 켜지지 않았습니다.</p>}
      {note && <p className="warning">{note}</p>}

      <div className="actions">
        <button disabled={working || !wallet || !market?.active} onClick={() => void chooseFile()}>백업할 파일 선택</button>
      </div>
      {prepared && <div className="quote-box">
        <b>{prepared.name}</b>
        <p>암호화 크기 {formatBytes(prepared.sizeBytes)} · root <code>{short(prepared.root)}</code></p>
        <label>보관 기간(일)
          <input type="number" min={1} max={3650} value={days}
            onChange={(event) => setDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)))} />
        </label>
        <p>예치금 <b>{formatEther(price)} IEUM</b> (3곳 × {days}일). 매일 보관 확인을 통과한 제공자에게만 하루 몫이 지급되고,
          남은 예치금은 기간이 끝나고 2일 뒤 돌려받을 수 있습니다.</p>
        {!confirming
          ? <button disabled={working || !ready} onClick={() => setConfirming(true)}>계약하고 올리기</button>
          : <div className="actions">
            <button disabled={working || !ready} onClick={() => void contractAndUpload()}>{formatEther(price)} IEUM 예치 확인</button>
            <button className="secondary" disabled={working} onClick={() => setConfirming(false)}>취소</button>
          </div>}
        {!ready && <p className="muted">거래 가능한 노드 상태에서만 계약할 수 있습니다.</p>}
      </div>}

      {transfers.jobs.length > 0 && <>
        <h3>진행 상황</h3>
        <ul className="transfer-list">
          {transfers.jobs.map((job) => <li key={job.id}>
            <span>{transfers.localFiles[job.root]?.name ?? short(job.root)}</span>
            <span className={job.state === "failed" ? "warning" : "muted"}>{describeJob(job)}</span>
          </li>)}
        </ul>
      </>}

      <h3>내 백업 목록</h3>
      {deals.length === 0 ? <p className="muted">아직 백업한 파일이 없습니다.</p> : <ul className="transfer-list">
        {deals.map(([id, deal]) => {
          const local = transfers.localFiles[deal.merkle_root];
          const refundable = now >= refundableAt(deal);
          return <li key={id}>
            <span><b>{local?.name ?? "다른 PC에서 올린 파일"}</b> · {formatBytes(deal.size_bytes)}</span>
            <span className="muted">{date(deal.start_at)} ~ {date(deal.end_at)} · 남은 예치 {formatEther(BigInt(deal.escrow))} IEUM</span>
            <span className="actions">
              <button className="secondary" disabled={working || !wallet} onClick={() => void restore(id)}>복원</button>
              {local && now < deal.end_at && <button className="secondary" disabled={working} onClick={() => void upload(id)}>다시 올리기</button>}
              {local && <button className="secondary" disabled={working} onClick={() => void forget(deal.merkle_root)}>PC 준비본 삭제</button>}
              {refundable && <button className="secondary" disabled={working || !ready} onClick={() => void refund(id)}>남은 예치금 받기</button>}
            </span>
          </li>;
        })}
      </ul>}
    </section>
  );
}
