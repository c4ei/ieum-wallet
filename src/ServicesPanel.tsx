import { Fragment, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ESCROW_DAYS, DEAL_STATE_LABELS, TEAM_ARBITER, attestationsByAttester, attestationsByHash, availableActions, createDealTx,
  dealActionTx, dealIdFromReceipt, dealRole, dealsOf, explainRevert, fileFingerprint, getDeal, ieum, notarizeTx, revokeTx,
  uidFromReceipt, type Attestation, type ContractTx, type Deal, type DealAction, type EthCall
} from "./services";

const SITE = "https://iem.aah.name";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const when = (sec: number) => (sec ? new Date(sec * 1000).toLocaleString("ko-KR") : "-");
const LABEL_KEY = "ieum-proof-labels";
function fileLabels(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(LABEL_KEY) ?? "{}"); } catch { return {}; }
}
function rememberLabel(hash: string, name: string) {
  const all = fileLabels(); all[hash.toLowerCase()] = name.slice(0, 120); localStorage.setItem(LABEL_KEY, JSON.stringify(all));
}
function left(deadline: number) {
  const s = deadline - Date.now() / 1000;
  if (s <= 0) return "기한 지남";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}일 ${h}시간 남음` : h ? `${h}시간 ${m}분 남음` : `${m}분 남음`;
}

export interface SentContract { hash: string; logs: { address: string; topics: string[] }[]; }
interface Props {
  address: string;
  ready: boolean;
  ethCall: EthCall;
  resolveParty: (input: string) => Promise<{ address: string; name?: string }>;
  sendContract: (tx: ContractTx, label: string) => Promise<SentContract>;
  copy: (text: string, label: string) => void;
}
interface Pending { title: string; lines: [string, string][]; warning: string; run: () => Promise<void>; }

export default function ServicesPanel({ address, ready, ethCall, resolveParty, sendContract, copy }: Props) {
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  // ---------- 파일 공증 ----------
  const [file, setFile] = useState<{ name: string; hash: string } | null>(null);
  const [found, setFound] = useState<{ total: number; items: Attestation[] } | null>(null);
  const [mine, setMine] = useState<Attestation[]>([]);
  const [lastUid, setLastUid] = useState("");

  // ---------- 안전거래 ----------
  const [deals, setDeals] = useState<{ items: Deal[]; pendingWei: bigint; total: number } | null>(null);
  const [openDeal, setOpenDeal] = useState<Deal | null>(null);
  const [dealNo, setDealNo] = useState("");
  const [form, setForm] = useState({ seller: "", title: "", amount: "", days: 7, arbiter: "team" as "team" | "custom" | "none", custom: "" });
  const [extendDays, setExtendDays] = useState(7);
  const [toSeller, setToSeller] = useState("");

  async function loadAll() {
    try {
      const [p, d] = await Promise.all([attestationsByAttester(ethCall, address), dealsOf(ethCall, address)]);
      setMine(p.items.slice().reverse());
      setDeals({ ...d, items: d.items.slice().reverse() });
    } catch (error) { setNote(`이음 서비스 기록을 불러오지 못했습니다: ${explainRevert(error)}`); }
  }
  useEffect(() => { void loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [address]);

  async function run(label: string, tx: ContractTx, after: (sent: SentContract) => Promise<void> | void) {
    if (!ready) { setNote("지갑 잠금을 풀고 네트워크 상태가 정상인지 먼저 확인해 주세요."); return; }
    setWorking(true);
    try {
      const sent = await sendContract(tx, label);
      await after(sent);
      await loadAll();
    } catch (error) {
      setNote(explainRevert(error));
    } finally {
      setWorking(false);
      setPending(null);
    }
  }

  async function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const f = event.target.files?.[0];
    event.target.value = "";
    if (!f) return;
    setFile(null); setFound(null); setLastUid(""); setNote("파일 지문을 계산하는 중…");
    try {
      const hash = await fileFingerprint(f);
      setFile({ name: f.name, hash });
      setFound(await attestationsByHash(ethCall, hash));
      setNote("");
    } catch (error) { setNote(explainRevert(error)); }
  }
  const alreadyMine = !!found?.items.some((i) => i.valid && i.attester.toLowerCase() === address.toLowerCase());

  function askNotarize() {
    if (!file) return;
    setPending({
      title: "이 파일을 공증할까요?",
      lines: [["파일", file.name], ["지문(SHA-256)", file.hash], ["수수료", "없음 (가스만 아주 조금)"]],
      warning: "체인에는 지문·지갑·시각만 남고 파일은 올라가지 않습니다. 원본 파일은 꼭 따로 보관하세요.",
      run: () => run("파일 공증", notarizeTx(file.hash), async (sent) => {
        rememberLabel(file.hash, file.name);
        const uid = uidFromReceipt(sent.logs) ?? "";
        setLastUid(uid);
        setFound(await attestationsByHash(ethCall, file.hash));
        setNote("공증을 마쳤습니다. 증명서 링크를 상대에게 보내면 누구나 확인할 수 있습니다.");
      })
    });
  }
  function askRevoke(item: Attestation) {
    setPending({
      title: "이 공증을 철회할까요?",
      lines: [["파일", fileLabels()[item.dataHash.toLowerCase()] || "(이름 모름)"], ["공증 시각", when(item.time)]],
      warning: "철회해도 기록은 지워지지 않고 \"철회됨\"으로 표시되며 되돌릴 수 없습니다.",
      run: () => run("공증 철회", revokeTx(item.uid), () => setNote("철회했습니다."))
    });
  }

  async function askCreate(event: FormEvent) {
    event.preventDefault();
    try {
      const seller = await resolveParty(form.seller);
      const arbiter = form.arbiter === "team" ? TEAM_ARBITER : form.arbiter === "custom" ? (await resolveParty(form.custom)).address : null;
      const tx = createDealTx({ seller: seller.address, arbiter, from: address, days: form.days, title: form.title, amount: form.amount });
      setPending({
        title: `${ieum(tx.value)}을(를) 안전거래에 맡길까요?`,
        lines: [["판매자", seller.name ? `${seller.name} (${seller.address})` : seller.address], ["거래", form.title.trim()],
          ["구매확정 기한", `${form.days}일 (지나면 판매자가 받아 갈 수 있음)`],
          ["분쟁 판정", form.arbiter === "team" ? "IEUM 운영팀" : form.arbiter === "custom" ? arbiter! : "없음 (분쟁 신청 불가)"]],
        warning: "구매확정을 누르기 전까지 판매자에게 가지 않습니다. 거래 제목과 주소는 체인에 공개됩니다.",
        run: () => run("안전거래 만들기", tx, async (sent) => {
          const id = dealIdFromReceipt(sent.logs);
          setForm((f) => ({ ...f, seller: "", title: "", amount: "" }));
          if (id) { setOpenDeal(await getDeal(ethCall, id)); setNote(`안전거래 #${id}를 만들었습니다. 거래 링크를 판매자에게 보내 주세요.`); }
        })
      });
    } catch (error) { setNote(explainRevert(error)); }
  }

  async function lookupDeal(event: FormEvent) {
    event.preventDefault();
    const id = Number(dealNo.replace(/\D/g, ""));
    const deal = await getDeal(ethCall, id).catch(() => null);
    if (!deal) { setNote("없는 거래 번호입니다."); return; }
    setOpenDeal(deal); setNote("");
  }

  const ACTION_TEXT: Record<DealAction, [string, string]> = {
    release: ["구매확정", "판매자에게 바로 보내지고 되돌릴 수 없습니다."],
    refund: ["환불하기", "구매자에게 전부 돌려주고 되돌릴 수 없습니다."],
    claim: ["대금 받기", "기한이 지나 판매자 지갑으로 받습니다."],
    dispute: ["분쟁 신청", "자동 구매확정이 멈추고 중재자가 판정합니다. 중재자에게 상황을 따로 알려 주세요."],
    extend: ["기한 늘리기", "구매확정 기한을 늘립니다. 줄일 수는 없습니다."],
    resolve: ["판정하기", "판매자 몫을 보내고 나머지는 구매자에게 돌려줍니다. 되돌릴 수 없습니다."],
    withdraw: ["보관금 찾기", "계약에 보관된 금액을 내 지갑으로 받습니다."]
  };
  function askAction(deal: Deal, action: DealAction) {
    try {
      const tx = dealActionTx(action, deal.id, { days: extendDays, toSeller, amountWei: deal.amountWei });
      const [label, warning] = ACTION_TEXT[action];
      const lines: [string, string][] = [["거래", `#${deal.id} ${deal.title}`], ["맡긴 금액", ieum(deal.amountWei)]];
      if (action === "extend") lines.push(["늘릴 기간", `${extendDays}일`]);
      if (action === "resolve") lines.push(["판매자 몫", `${toSeller} IEUM`]);
      setPending({
        title: `${label}할까요?`, lines, warning,
        run: () => run(label, tx, async () => { setOpenDeal(await getDeal(ethCall, deal.id)); setNote(`${label}을(를) 마쳤습니다.`); })
      });
    } catch (error) { setNote(explainRevert(error)); }
  }
  function askWithdraw() {
    const [label, warning] = ACTION_TEXT.withdraw;
    setPending({ title: `${label}할까요?`, lines: [["금액", ieum(deals?.pendingWei ?? 0n)]], warning, run: () => run(label, dealActionTx("withdraw"), () => setNote("보관금을 받았습니다.")) });
  }

  function dealCard(deal: Deal) {
    const role = dealRole(deal, address), actions = availableActions(deal, address);
    const roleText = role === "buyer" ? "구매자" : role === "seller" ? "판매자" : role === "arbiter" ? "중재자" : "참여 안 함";
    return (
      <div className="stack service-deal">
        <h3>#{deal.id} {deal.title} <small className="muted">· 나는 {roleText}</small></h3>
        <dl className="network-status">
          <dt>상태</dt><dd><b>{deal.claimable ? "자동 구매확정 가능" : DEAL_STATE_LABELS[deal.state]}</b></dd>
          <dt>맡긴 금액</dt><dd>{ieum(deal.amountWei)}</dd>
          <dt>구매자</dt><dd><code>{deal.buyer}</code></dd>
          <dt>판매자</dt><dd><code>{deal.seller}</code></dd>
          <dt>중재자</dt><dd>{deal.arbiter ? <code>{deal.arbiter}</code> : "없음"}</dd>
          {deal.open
            ? <><dt>구매확정 기한</dt><dd>{when(deal.deadline)} · {deal.state === "disputed" ? "분쟁 중이라 멈춤" : left(deal.deadline)}</dd></>
            : <><dt>결과</dt><dd>판매자 {ieum(deal.toSellerWei)} · 구매자 {ieum(deal.amountWei - deal.toSellerWei)}</dd></>}
        </dl>
        {actions.includes("extend") && <label>기한 늘리기<select value={extendDays} onChange={(e) => setExtendDays(Number(e.target.value))}>{ESCROW_DAYS.map((d) => <option key={d} value={d}>{d}일</option>)}</select></label>}
        {actions.includes("resolve") && <label>판매자 몫 (IEUM, 나머지는 구매자)<input value={toSeller} onChange={(e) => setToSeller(e.target.value)} inputMode="decimal" placeholder={`0 ~ ${ieum(deal.amountWei)}`} /></label>}
        {actions.length > 0 && <div className="actions">{actions.map((a) => <button key={a} className={a === "refund" || a === "dispute" ? "secondary" : ""} disabled={working} onClick={() => askAction(deal, a)}>{ACTION_TEXT[a][0]}</button>)}</div>}
        {deal.open && !actions.length && <p className="muted">{role ? "지금은 기다리는 단계입니다." : "이 거래의 구매자·판매자·중재자 지갑에서만 버튼이 보입니다."}</p>}
        <div className="actions"><button className="secondary" onClick={() => copy(`${SITE}/escrow/${deal.id}`, "거래 링크")}>거래 링크 복사</button><button className="secondary" onClick={() => setOpenDeal(null)}>닫기</button></div>
      </div>
    );
  }

  return (
    <div className="stack">
      {note && <p className="card service-note" role="status">{note}</p>}
      <section className="card stack">
        <span className="eyebrow">IEUM PROOF</span>
        <h2>파일 공증</h2>
        <p className="muted">계약서·작품·졸업장 같은 파일의 지문(SHA-256)만 이음체인에 남겨, 그 시점에 이 파일이 있었고 바뀌지 않았다는 걸 누구나 확인하게 합니다. 파일은 이 기기 밖으로 나가지 않습니다.</p>
        <label>파일 고르기 (최대 200MB)<input type="file" onChange={(e) => void pickFile(e)} /></label>
        {file && <dl className="network-status"><dt>파일</dt><dd>{file.name}</dd><dt>지문</dt><dd><code>{file.hash}</code></dd></dl>}
        {found && (found.items.length
          ? <p>이 파일은 이미 <b>{found.total}번</b> 공증됐습니다. 최초 공증 {when(found.items[0].time)} · <code>{short(found.items[0].attester)}</code>{found.items[0].issuer && ` ✔ ${found.items[0].issuer}`}
            <button className="text-button" onClick={() => copy(`${SITE}/proof/${found.items[0].uid}`, "증명서 링크")}>증명서 링크 복사</button></p>
          : <p><b>아직 아무도 공증하지 않은 파일입니다.</b> 지금 공증하면 가장 먼저 기록됩니다.</p>)}
        {file && <button disabled={working || !ready || alreadyMine} onClick={askNotarize}>{alreadyMine ? "이미 내 지갑으로 공증한 파일" : "이 파일 공증하기"}</button>}
        {lastUid && <p className="online">공증 완료 · <button className="text-button" onClick={() => copy(`${SITE}/proof/${lastUid}`, "증명서 링크")}>증명서 링크 복사</button></p>}
        <details className="utility-disclosure"><summary>내 공증 기록 ({mine.length})</summary>
          <ul className="transfer-list">{mine.map((item) => (
            <li key={item.uid}><b>{fileLabels()[item.dataHash.toLowerCase()] || "(이름 모름)"}</b>
              <span>{when(item.time)} · {item.revoked ? "철회됨" : item.valid ? "유효" : "만료됨"}</span>
              <div className="actions"><button className="secondary" onClick={() => copy(`${SITE}/proof/${item.uid}`, "증명서 링크")}>증명서 링크</button>
                {item.valid && <button className="secondary" disabled={working} onClick={() => askRevoke(item)}>철회</button>}</div></li>))}
            {!mine.length && <li><span>아직 공증한 파일이 없습니다.</span></li>}</ul>
        </details>
      </section>

      <section className="card stack">
        <span className="eyebrow">IEUM SAFE DEAL</span>
        <h2>안전거래</h2>
        <p className="muted">구매자가 IEUM을 계약에 맡기고, 받은 뒤 <b>구매확정</b>하면 판매자에게 보냅니다. 판매자는 언제든 환불할 수 있고, 기한까지 아무 일도 없으면 판매자가 받아 갑니다. 수수료는 없습니다.</p>
        {openDeal && dealCard(openDeal)}
        <form className="stack" onSubmit={askCreate}>
          <h3>새 거래 만들기 (구매자)</h3>
          <label>판매자 지갑<input value={form.seller} onChange={(e) => setForm({ ...form, seller: e.target.value })} placeholder="0x... 또는 이름.ieum" required /></label>
          <label>무엇을 거래하나요?<input value={form.title} maxLength={40} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="예: 중고 키보드 (개인정보는 적지 마세요)" required /></label>
          <label>맡길 금액 (IEUM)<input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} inputMode="decimal" placeholder="0.0" required /></label>
          <label>구매확정 기한<select value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })}>{ESCROW_DAYS.map((d) => <option key={d} value={d}>{d}일</option>)}</select></label>
          <label>분쟁이 생기면<select value={form.arbiter} onChange={(e) => setForm({ ...form, arbiter: e.target.value as typeof form.arbiter })}>
            <option value="team">IEUM 운영팀이 판정</option><option value="custom">둘 다 믿는 다른 사람이 판정</option><option value="none">중재 없음 (서로 믿을 때만)</option></select></label>
          {form.arbiter === "custom" && <label>중재자 지갑<input value={form.custom} onChange={(e) => setForm({ ...form, custom: e.target.value })} placeholder="0x... 또는 이름.ieum" required /></label>}
          <button disabled={working || !ready}>확인 후 맡기기</button>
        </form>
        <form className="actions" onSubmit={lookupDeal}><input value={dealNo} onChange={(e) => setDealNo(e.target.value)} placeholder="거래 번호 (판매자는 받은 링크의 숫자)" inputMode="numeric" /><button className="secondary">거래 열기</button></form>
        {deals && deals.pendingWei > 0n && <p>계약에 보관된 금액 {ieum(deals.pendingWei)} <button disabled={working || !ready} onClick={askWithdraw}>보관금 찾기</button></p>}
        <details className="utility-disclosure" open={!!deals?.items.some((d) => d.open)}><summary>내 거래 ({deals?.total ?? 0})</summary>
          <ul className="transfer-list">{deals?.items.map((d) => (
            <li key={d.id}><b>#{d.id} {d.title}</b>
              <span>{dealRole(d, address) === "buyer" ? "구매" : dealRole(d, address) === "seller" ? "판매" : "중재"} · {ieum(d.amountWei)} · {d.claimable ? "자동 구매확정 가능" : DEAL_STATE_LABELS[d.state]}</span>
              <div className="actions"><button className="secondary" onClick={() => { setOpenDeal(d); setNote(""); document.querySelector(".service-deal")?.scrollIntoView({ behavior: "smooth" }); }}>열기</button></div></li>))}
            {!deals?.items.length && <li><span>아직 안전거래가 없습니다.</span></li>}</ul>
        </details>
        <button className="secondary" disabled={working} onClick={() => void loadAll()}>새로고침</button>
      </section>

      {pending && (
        <div className="modal-backdrop">
          <section className="modal card" role="dialog" aria-modal="true" aria-label={pending.title}>
            <span className="eyebrow">마지막 확인</span>
            <h2>{pending.title}</h2>
            <dl>{pending.lines.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd><code>{v}</code></dd></Fragment>)}</dl>
            <p className="warning">{pending.warning}</p>
            <div className="actions"><button onClick={() => void pending.run()} disabled={working}>{working ? "네트워크에 제출 중…" : "확인하고 보내기"}</button>
              <button className="secondary" onClick={() => setPending(null)} disabled={working}>취소</button></div>
          </section>
        </div>
      )}
    </div>
  );
}
