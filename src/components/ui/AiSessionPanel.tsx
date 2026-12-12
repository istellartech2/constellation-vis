import { useEffect, useRef, useState } from "react";
import { Copy, Check, ChevronDown, LoaderCircle, Sparkles, Unplug } from "lucide-react";
import { aiInstructions, copyAiInstructions } from "../../lib/aiHandoff";
import { Button } from "./button";
import { commitRemoteScenario, type RemoteScenario } from "../../lib/remoteScenario";
import { sessionRequest, SessionClientError, type SessionCredentials, type SessionSnapshot } from "../../lib/sessionClient";
import type { CommittedScenario } from "../../lib/scenario";

interface Props {
  getScenario: () => RemoteScenario;
  onApply: (scenario: RemoteScenario, committed: CommittedScenario) => void;
}
export default function AiSessionPanel({ getScenario, onApply }: Props) {
  const [session, setSession] = useState<SessionCredentials | null>(null);
  const [busy, setBusy] = useState<"copy" | "end" | null>(null);
  const [status, setStatus] = useState("");
  const [showCredentials, setShowCredentials] = useState(false);
  const [copied, setCopied] = useState(false);
  const applyRef = useRef(onApply);
  const inFlight = useRef(false);
  const origin = window.location.origin;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const [endError, setEndError] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (session) panel.current?.scrollIntoView({ block: "nearest" });
  }, [session]);
  useEffect(() => { applyRef.current = onApply; }, [onApply]);

  useEffect(() => {
    if (!session) return;
    const abort = new AbortController();
    let lastRevision = -1;
    let pendingAck: { revision: number; status: "applied" | "error" } | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    async function poll() {
      try {
        if (Date.now() >= new Date(session!.expiresAt).getTime()) {
          setSession(null); setStatus("有効期限が切れました。再開するにはもう一度コピーしてください。"); return;
        }
        if (pendingAck) {
          try { await sessionRequest(`/${session!.sessionId}`, "PATCH", session!.ownerToken, pendingAck, abort.signal); }
          catch (e) { if (!(e instanceof SessionClientError && e.status === 409)) throw e; }
          pendingAck = null;
        }
        const snapshot = await sessionRequest<SessionSnapshot>(`/${session!.sessionId}?after=${lastRevision}`, "GET", session!.ownerToken, undefined, abort.signal);
        if (abort.signal.aborted) return;
        if (failures > 0) setStatus("再接続しました。AIの変更を待っています");
        if (snapshot.scenario && snapshot.revision !== lastRevision) {
          try {
            const committed = commitRemoteScenario(snapshot.scenario);
            applyRef.current(snapshot.scenario, committed);
            pendingAck = { revision: snapshot.revision, status: "applied" };
            setStatus(snapshot.revision === 0 ? "" : "AIの変更を3Dビューに反映しました");
          } catch {
            pendingAck = { revision: snapshot.revision, status: "error" };
            setStatus("変更を反映できませんでした。AIに設定の修正を依頼してください。");
          }
          lastRevision = snapshot.revision;
        }
        failures = 0;
      } catch (e) {
        if (abort.signal.aborted) return;
        if (e instanceof SessionClientError && e.status === 401) {
          setSession(null); setStatus("連携が終了しました。表示中の設定はそのまま残ります。"); return;
        }
        failures++;
        setStatus("通信が途切れました。再接続しています…");
      }
      if (!abort.signal.aborted) timer = setTimeout(poll, Math.min(30000, 2000 * 2 ** Math.min(failures, 4)));
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [session]);

  async function copy() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy("copy");
    setShowCredentials(false);
    setCopied(false);
    try {
      if (session) {
        setCopied(await copyAiInstructions(aiInstructions(origin, session), navigator.clipboard, window.ClipboardItem));
        return;
      }
      setStatus("");
      setEndError(false);
      const scenario = getScenario();
      try {
        commitRemoteScenario(scenario);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        if (reason.includes("256 KiB")) setStatus("設定が大きすぎます。256 KiB以内に減らしてください。");
        else if (reason.includes("2000 satellites")) setStatus("連携できる衛星は合計2,000機までです。");
        else if (reason.includes("500 ground stations")) setStatus("連携できる地上局は500局までです。");
        else setStatus("衛星・コンステレーション・地上局の入力内容を確認してください。");
        return;
      }
      const created = sessionRequest<SessionCredentials>("", "POST", undefined, { scenario });
      const text = created.then(credentials => aiInstructions(origin, credentials));
      const copying = copyAiInstructions(text, navigator.clipboard, window.ClipboardItem);
      setSession(await created);
      setCopied(await copying);
    } catch (error) {
      setStatus(error instanceof SessionClientError && error.status === 429
        ? "連携の開始回数が上限に達しました。時間をおいてお試しください。"
        : "連携を開始できませんでした。通信を確認してもう一度お試しください。");
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function end() {
    if (!session || inFlight.current) return;
    inFlight.current = true;
    setBusy("end");
    setShowCredentials(false);
    try {
      await sessionRequest(`/${session.sessionId}`, "DELETE", session.ownerToken);
    } catch (error) {
      if (!(error instanceof SessionClientError && error.status === 401)) {
        setEndError(true);
        return;
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
    setSession(null);
    setStatus("連携を終了しました。現在の表示はそのまま残ります。");
  }

  return (
    <section ref={panel} className="mb-3 border-t border-line text-fg" aria-label="AI連携">
      <details className="group/ai space-y-2">
        <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-xs text-fg-muted hover:text-fg [&::-webkit-details-marker]:hidden">
          <Sparkles className="size-3.5" aria-hidden />AI連携
          {session && (
            <span className="text-xs text-fg-muted">
              <time dateTime={session.expiresAt}>{new Date(session.expiresAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}</time> まで連携中
            </span>
          )}
          <ChevronDown className="ml-auto size-4 group-open/ai:rotate-180" aria-hidden />
        </summary>
        {!session && (
          <p className="text-xs leading-relaxed text-fg-muted">
            コピーすると今の設定を1時間だけ共有します。AIからの変更は自動で反映されます。
          </p>
        )}
        {session && (
          <div role="status" className="rounded-lg bg-sunken p-3 text-xs leading-relaxed">
            {copied ? (
              <>
                <p className="flex items-center gap-1.5 font-medium text-success"><Check className="size-4" aria-hidden />コピーしました</p>
                <p className="mt-1">AIに貼り付けて、変更したい内容を伝えてください。</p>
                <p className="mt-1 text-fg-muted">例「地球を衛星写真にして、国境線を表示して」</p>
              </>
            ) : busy === "copy" ? "コピー中…" : (
              <>
                <p>自動コピーできませんでした。再試行するか、手動でコピーしてください。</p>
                <button type="button" data-slot="button" className="mt-1 min-h-8 text-brand-text underline"
                  aria-expanded={showCredentials} onClick={() => setShowCredentials(!showCredentials)}>
                  {showCredentials ? "接続キーを隠す" : "接続キーを含む文章を表示"}
                </button>
                {showCredentials && (
                  <textarea aria-label="AIに貼り付ける文章（秘密）" readOnly value={aiInstructions(origin, session)}
                    onFocus={event => event.target.select()} onClick={event => event.currentTarget.select()}
                    className="mt-2 h-28 w-full rounded border border-line-strong bg-raised p-2 font-mono text-xs" />
                )}
              </>
            )}
          </div>
        )}

        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="h-10 flex-1 gap-1.5 text-xs" disabled={!!busy} onClick={copy}>
            {busy === "copy" ? <LoaderCircle className="animate-spin" aria-hidden /> : <Copy aria-hidden />}
            {busy === "copy" ? "準備中…" : session ? "もう一度コピー" : "AI連携を開始してコピー"}
          </Button>
          {session && (
            <Button size="sm" variant="ghost" className="h-10 gap-1 text-xs hover:text-danger" disabled={!!busy} onClick={end}>
              <Unplug aria-hidden />{busy === "end" ? "終了中…" : "連携を終了"}
            </Button>
          )}
        </div>

        {session && endError && <p role="alert" className="text-xs text-danger">終了できませんでした。もう一度「連携を終了」を押してください。</p>}
        {status && <p role="status" className="text-xs leading-relaxed text-fg">{status}</p>}
        <p className="text-xs leading-relaxed text-fg-muted">
          {local ? "ローカル版のため、同じPCで動くAIに貼り付けてください。" : "HTTP通信に対応したAIが必要です。"}
          {session ? "このページを開いたままにしてください。" : "信頼できるAIにだけ共有してください。"}
        </p>
        <details className="group text-xs text-fg-muted">
          <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1 hover:text-fg [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3.5 group-open:rotate-180" aria-hidden />共有の範囲と終了方法
          </summary>
          <p className="leading-relaxed">コピーした文章には編集用の秘密のキーが含まれます。連携中のAIの変更は自動で反映され、手元での編集は上書きされることがあります。</p>
          <p className="mt-1 leading-relaxed">開始時の設定はサーバーに一時保存されます。「連携を終了」で削除し、キーを無効にできます。再読み込みだけでは終了せず、開始から1時間で失効します。</p>
        </details>
      </details>
    </section>
  );
}
