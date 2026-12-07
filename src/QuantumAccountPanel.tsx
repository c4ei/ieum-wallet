import { type FormEvent, useEffect, useMemo, useState } from "react";
import { formatAah, validateTransfer } from "./wallet";
import { parseHexQuantity, rpcCall } from "./rpc";
import { assertNoPendingTransaction, assertSufficientBalance, submissionErrorMessage } from "./transactionSubmission";
import { isPqAddress, pqAccountFromMnemonic, pqEvmAddress, signLegacyTransfer, signPqTransfer, type NativeTransfer } from "./pq";
import { signPqRewardLink } from "./myNode";
import { fetchFeeQuote, legacyTransferFee, pqTransferFee } from "./feeQuote";

interface Props {
  vault: { address: string; privateKey: string; mnemonic?: string };
  rpcUrl: string;
  legacyBalance: bigint;
  networkReady: boolean;
  onSubmitted: () => Promise<void> | void;
}

type Pending = { kind: "migrate" | "send"; to: string; amount: bigint; fee: bigint };

/** ML-DSA-44(FIPS 204) 양자내성 계정. 같은 12단어 SEED에서 만들어지며 별도 백업이 필요 없습니다. */
export default function QuantumAccountPanel({ vault, rpcUrl, legacyBalance, networkReady, onSubmitted }: Props) {
  const account = useMemo(() => vault.mnemonic ? pqAccountFromMnemonic(vault.mnemonic) : null, [vault.mnemonic]);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [serverPeerId, setServerPeerId] = useState("");
  const [serverLink, setServerLink] = useState("");
  const evmAddress = useMemo(() => account ? pqEvmAddress(account.address) : "", [account?.address]);

  async function refreshBalance() {
    if (!account) return;
    try {
      setBalance(parseHexQuantity(await rpcCall<string>(rpcUrl, "eth_getBalance", [account.address, "latest"])));
    } catch (error) {
      setStatus(`ieum1 잔액 조회 실패: ${String(error)}`);
    }
  }

  useEffect(() => { void refreshBalance(); }, [account?.address, rpcUrl, legacyBalance]);

  if (!account) {
    return <details className="utility-disclosure quantum-account">
      <summary><span className="utility-icon" aria-hidden="true">⚛</span><span className="utility-title"><strong>양자내성 계정 (ieum1)</strong><small>SEED로 만든 지갑에서 사용할 수 있어요</small></span><span className="utility-action">열기</span></summary>
      <div className="disclosure-body"><p className="muted">이 금고에는 12단어 SEED가 없어 양자내성 계정을 만들 수 없습니다. 새 SEED 지갑을 만든 뒤 잔액을 그 지갑의 ieum1 주소로 옮겨 주세요.</p></div>
    </details>;
  }

  async function nonceOf(address: string) {
    const [latest, pendingNonce] = await Promise.all([
      rpcCall<string>(rpcUrl, "eth_getTransactionCount", [address, "latest"]),
      rpcCall<string>(rpcUrl, "eth_getTransactionCount", [address, "pending"])
    ]);
    assertNoPendingTransaction(parseHexQuantity(latest), parseHexQuantity(pendingNonce));
    return parseHexQuantity(pendingNonce);
  }

  async function submit(tx: NativeTransfer) {
    const id = await rpcCall<string>(rpcUrl, "ieum_sendSignedTransaction", [tx]);
    setStatus(`제출했습니다. 블록 확정을 기다리는 중… (${id.slice(0, 18)}…)`);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 2_000));
      const receipt = await rpcCall<{ status?: string } | null>(rpcUrl, "eth_getTransactionReceipt", [id]).catch(() => null);
      if (receipt) {
        setStatus(receipt.status === "0x0" ? "거래가 블록에 들어갔지만 실패했습니다." : "블록에 확정되었습니다.");
        return;
      }
    }
    setStatus("아직 확정되지 않았습니다. 잠시 뒤 잔액을 새로고침해 확인해 주세요.");
  }

  // 서버에서 따로 돌리는 노드의 보상을 이 ieum1 계정으로 받도록 reward_link.json 내용을 만듭니다.
  // 서명은 이 기기에서만 하고, 서버에는 서명된 연결 파일만 올라갑니다(개인키는 나가지 않음).
  function makeServerLink(event: FormEvent) {
    event.preventDefault();
    try {
      setServerLink(JSON.stringify(signPqRewardLink(account!, serverPeerId.trim()), null, 2));
    } catch (error) {
      setServerLink("");
      setStatus(String(error instanceof Error ? error.message : error));
    }
  }

  async function requestMigrate() {
    const fee = legacyTransferFee(await fetchFeeQuote(rpcUrl, vault.address));
    const amountToMove = legacyBalance - fee;
    if (amountToMove <= 0n) return setStatus("옮길 0x 잔액이 수수료보다 적습니다.");
    setPending({ kind: "migrate", to: account!.address, amount: amountToMove, fee });
  }

  async function requestSend(event: FormEvent) {
    event.preventDefault();
    try {
      const recipient = to.trim();
      const value = validateTransfer(recipient, amount);
      const fee = pqTransferFee(await fetchFeeQuote(rpcUrl, account!.address));
      assertSufficientBalance(balance ?? 0n, value, 1, fee);
      setPending({ kind: "send", to: recipient, amount: value, fee });
    } catch (error) {
      setStatus(String(error instanceof Error ? error.message : error));
    }
  }

  async function confirm() {
    if (!pending || busy) return;
    setBusy(true);
    try {
      if (!networkReady) throw new Error("노드가 송금 가능한 정상 상태인지 먼저 새로고침으로 확인해 주세요.");
      if (pending.kind === "migrate") {
        const nonce = await nonceOf(vault.address);
        await submit(signLegacyTransfer(vault.privateKey, vault.address, account!.address, pending.amount, nonce, pending.fee));
      } else {
        const nonce = await nonceOf(account!.address);
        await submit(signPqTransfer(account!, pending.to, pending.amount, nonce, pending.fee));
        setTo(""); setAmount("");
      }
      await onSubmitted();
      await refreshBalance();
    } catch (error) {
      setStatus(submissionErrorMessage(error));
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  return <details className="utility-disclosure quantum-account" open>
    <summary><span className="utility-icon" aria-hidden="true">⚛</span><span className="utility-title"><strong>양자내성 계정 (ieum1)</strong><small>ML-DSA-44 · 양자 컴퓨터로도 서명을 위조할 수 없어요</small></span><span className="utility-action">열기</span></summary>
    <div className="disclosure-body stack">
      <p>잔액 <b>{balance === null ? "확인 중" : formatAah(balance)}</b></p>
      <code className="pq-address">{account.address}</code>
      <div className="actions">
        <button type="button" className="secondary small" onClick={() => void navigator.clipboard.writeText(account.address)}>ieum1 주소 복사</button>
        <button type="button" className="secondary small" onClick={() => void refreshBalance()}>새로고침</button>
      </div>
      <p className="muted">같은 12단어 SEED에서 만들어지므로 따로 백업할 필요가 없습니다. 0x 계정은 공개키가 드러나면 미래의 양자 컴퓨터에 취약하므로, 잔액을 ieum1로 옮겨 두는 것을 권장합니다.</p>
      <button type="button" onClick={() => void requestMigrate()} disabled={busy || legacyBalance <= 0n}>0x 잔액 전부 ieum1로 옮기기</button>
      <form onSubmit={requestSend} className="stack">
        <label>받는 주소<input value={to} onChange={event => { setTo(event.target.value); setPending(null); }} placeholder="ieum1... 또는 0x..." required /></label>
        <label>수량<input value={amount} onChange={event => { setAmount(event.target.value); setPending(null); }} inputMode="decimal" placeholder="0.0" required /></label>
        <button className="secondary" disabled={busy}>ieum1 계정에서 보내기</button>
      </form>
      {pending && <div className="pq-confirm">
        <p><b>{formatAah(pending.amount)}</b>를 {pending.kind === "migrate" ? "0x 계정에서 내 ieum1 계정으로" : "ieum1 계정에서"} 보냅니다.</p>
        <p className="muted">받는 주소 <code>{pending.to}</code> · 수수료 {formatAah(pending.fee)}(바이트당 요금) · 전송 후 취소할 수 없습니다.</p>
        <div className="actions"><button type="button" onClick={() => void confirm()} disabled={busy}>{busy ? "제출 중…" : "확인하고 보내기"}</button><button type="button" className="secondary" onClick={() => setPending(null)} disabled={busy}>취소</button></div>
      </div>}
      <details className="pq-advanced">
        <summary>계약용 주소 · 서버 노드 보상</summary>
        <p className="muted">계약(이름·공증·안전거래 등) 안에서 이 계정은 아래 0x 주소로 보입니다. 이 주소로 들어온 코인은 다음 계약 거래 때 ieum1 잔액으로 합쳐집니다. (Core 프로토콜 v11부터)</p>
        <code className="pq-address">{evmAddress}</code>
        <form onSubmit={makeServerLink} className="stack">
          <label>서버 노드 PeerId<input value={serverPeerId} onChange={event => { setServerPeerId(event.target.value); setServerLink(""); }} placeholder="12D3KooW..." /></label>
          <button className="secondary small" disabled={!serverPeerId.trim()}>보상 연결 파일 만들기</button>
        </form>
        {serverLink && <>
          <p className="muted">노드 폴더의 data/keys/reward_link.json에 이 내용을 넣고 노드를 다시 시작하면 보상이 ieum1 계정으로 적립됩니다. 이 PeerId 전용 서명이라 다른 노드에는 쓸 수 없습니다.</p>
          <textarea readOnly rows={6} value={serverLink} />
          <button type="button" className="secondary small" onClick={() => void navigator.clipboard.writeText(serverLink)}>연결 파일 내용 복사</button>
        </>}
      </details>
      {status && <p className="muted" role="status">{status}</p>}
    </div>
  </details>;
}

