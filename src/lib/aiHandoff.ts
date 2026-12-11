import type { SessionCredentials } from "./sessionClient";

type Controller = Pick<SessionCredentials, "sessionId" | "controllerToken" | "expiresAt">;

/** The owner credential is never part of the AI handoff. */
export function aiInstructions(origin: string, { sessionId, controllerToken, expiresAt }: Controller) {
  return [
    "衛星シミュレーターの現在のシナリオを確認し、私が依頼した変更だけを反映してください。依頼がまだなければ、何を変更したいか聞いてください。",
    "この接続キーは秘密です。URL、ログ、返信には含めず、次のセッションへのリクエストヘッダーにのみ使用してください。",
    `${origin}/api/sessions/${sessionId}`,
    `Authorization: Bearer ${controllerToken}`,
    `有効期限 ${expiresAt}`,
    `仕様 ${origin}/ai-api.md （認証不要）`,
    'GETでscenarioとrevisionを取得し、PUTでJSON {"expectedRevision":取得したrevision,"operation":変更内容} を送ります。409なら再取得して差分を確認してください。',
    "GETでapplicationStatusがappliedかつappliedRevisionが更新したrevisionと一致することを確認してから完了を報告してください。",
  ].join("\n");
}

/** Start the write inside the click gesture, even while the POST is in flight.
 * A denied clipboard must never cause another session to be created. */
export async function copyAiInstructions(
  text: Promise<string> | string,
  clipboard: Pick<Clipboard, "write" | "writeText"> | undefined,
  Item: typeof ClipboardItem | undefined,
): Promise<boolean> {
  try {
    if (!clipboard) {
      await text;
      return false;
    }
    if (typeof text === "string") {
      await clipboard.writeText(text);
    } else if (Item && clipboard.write) {
      const blob = text.then(value => new Blob([value], { type: "text/plain" }));
      // Some browsers reject the write without ever consuming the blob.
      void blob.catch(() => {});
      await clipboard.write([new Item({ "text/plain": blob })]);
    } else {
      await clipboard.writeText(await text);
    }
    return true;
  } catch {
    return false;
  }
}
