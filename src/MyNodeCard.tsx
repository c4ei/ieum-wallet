import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  buildMyNodeView,
  formatDuration,
  loadMyNode,
  shortId,
  type LocalNodeStatus,
  type MyNodeView,
  type PeerInfo
} from "./myNode";

const REFRESH_MS = 60_000;

export default function MyNodeCard() {
  const [node, setNode] = useState<LocalNodeStatus | null>(null);
  const [view, setView] = useState<MyNodeView | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const result = await loadMyNode();
      setNode(result.node);
      setView(buildMyNodeView(result.node, result.accrual));
      setPeers(result.peers);
      setError("");
    } catch (reason) {
      setError(`내장 Core에 연결하지 못했습니다: ${String(reason)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function copyRewardAddress() {
    if (!node?.rewardAddress) return;
    await navigator.clipboard.writeText(node.rewardAddress);
    setNotice("보상 주소를 복사했습니다.");
  }

  async function openRewardAddress() {
    if (!node?.rewardAddress) return;
    try {
      await invoke("open_ieum_address", { address: node.rewardAddress });
    } catch (reason) {
      setNotice(`탐색기를 열지 못했습니다: ${String(reason)}`);
    }
  }

  return (
    <section className="card my-node">
      <h2>내 노드</h2>
      {error && <p className="warning">{error}</p>}
      {node && view && <>
        <p className={view.reachabilityTone}>{view.reachabilityLabel}</p>
        {view.guidance && <p className="muted">{view.guidance}</p>}
        {view.expiryWarning && view.expiresAt && <p className="warning">
          잠긴 적립 {view.locked} IEUM이 {view.expiresAt.toLocaleDateString()}에 소멸됩니다. 지갑을 켜 두면 적립이 이어지며 기한이 늘어납니다.
        </p>}
        <dl className="network-status">
          <dt>Core</dt><dd>v{node.version}</dd>
          <dt>가동 시간</dt><dd>{formatDuration(node.uptimeSeconds)}</dd>
          <dt>피어</dt><dd>{node.peers}개</dd>
          <dt>블록</dt><dd>{node.height.toLocaleString()}{node.syncing ? " (동기화 중)" : ""}</dd>
          {node.publicAddress && <><dt>외부 주소</dt><dd className="mono">{node.publicAddress}</dd></>}
          <dt>보상 주소</dt><dd className="mono">{node.rewardAddress ?? "-"}</dd>
          <dt>잠긴 적립</dt><dd>{view.locked} IEUM</dd>
          <dt>오늘 적립</dt><dd>{view.todayUsed} / {view.dailyCap} IEUM</dd>
          {view.expiresAt && !view.expiryWarning && <><dt>적립 유효</dt><dd>{view.expiresAt.toLocaleDateString()}까지</dd></>}
        </dl>
        {node.rewardAddress && <div className="actions">
          <button type="button" className="secondary" onClick={() => void copyRewardAddress()}>보상 주소 복사</button>
          <button type="button" className="secondary" onClick={() => void openRewardAddress()}>탐색기에서 보기 ↗</button>
        </div>}
        {notice && <p className="muted">{notice}</p>}
        <div className="bond-progress" aria-label={`담보 ${view.bondPercent}%`}>
          <div className="bond-progress-bar" style={{ width: `${view.bondPercent}%` }} />
        </div>
        <p className="muted">담보 {view.bond} / {view.bondRequired} IEUM{view.daysToBond > 0 ? ` · 최소 ${view.daysToBond}일 남음` : ""}</p>
        <p className="muted">잠긴 적립은 보낼 수 없고, 100 IEUM이 모이면 보상 노드 담보로 쓰입니다. 보상 주소는 이 PC 노드의 전용 지갑입니다.</p>
        {peers.length > 0 && <details className="peer-list">
          <summary>연결된 피어 {peers.length}개</summary>
          <ul>
            {peers.map((peer) => <li key={peer.peerId}>
              <span className="mono">{shortId(peer.peerId)}</span>
              <span>{peer.direction ?? "-"}</span>
              <span>{formatDuration(peer.connectedSeconds)}</span>
            </li>)}
          </ul>
        </details>}
      </>}
      <button className="secondary" onClick={() => void refresh()}>새로고침</button>
    </section>
  );
}

// Light 지갑 사용자에게 Normal 지갑으로 노드를 운영하면 IEUM이 적립된다는 것을 알립니다.
export function NodeRewardPromo() {
  const [error, setError] = useState("");
  // Normal(내장 Core)은 데스크톱 전용이라 모바일에서는 보이지 않습니다.
  if (/Android|iPhone|iPad/i.test(navigator.userAgent)) return null;
  return (
    <section className="card my-node node-promo">
      <h2>노드를 켜 두고 IEUM 받기</h2>
      <p>Normal 지갑은 PC에서 IEUM 노드를 함께 실행합니다. 켜 두는 동안 하루 최대 0.3 IEUM이 잠긴 적립으로 쌓이고, 100 IEUM이 모이면 보상 노드 담보가 됩니다.</p>
      <p className="muted">공유기에서 UDP 7001 포트를 열어 외부에서 접속할 수 있는 공개 노드가 되면 네트워크에 더 크게 기여합니다.</p>
      <button type="button" onClick={() => invoke("open_normal_download").catch((reason) => setError(String(reason)))}>Normal 지갑 내려받기 ↗</button>
      {error && <p className="warning">{error}</p>}
    </section>
  );
}
