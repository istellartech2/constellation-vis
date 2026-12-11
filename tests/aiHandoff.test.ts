import { expect, it, mock } from "bun:test";
import { aiInstructions, copyAiInstructions } from "../src/lib/aiHandoff";

const credentials = {
  sessionId: "demo",
  ownerToken: "private-owner-key",
  controllerToken: "example-controller-key",
  expiresAt: "2026-12-12T12:00:00.000Z",
};

it("shares only the controller credential and scopes it to the session", () => {
  const text = aiInstructions("http://localhost:5173", credentials);
  expect(text).toContain("http://localhost:5173/api/sessions/demo\n");
  expect(text).toContain("Authorization: Bearer example-controller-key");
  expect(text).not.toContain(credentials.ownerToken);
  expect(text).toContain(credentials.expiresAt);
  expect(text).toContain("appliedRevision");
  expect(text).toContain("expectedRevision");
});

it("requests clipboard access during the click, before the API returns", async () => {
  let resolve!: (text: string) => void;
  const pending = new Promise<string>(done => { resolve = done; });
  class Item {
    constructor(readonly content: Record<string, Promise<Blob>>) {}
  }
  let copied = "";
  const write = mock(async ([item]: Item[]) => {
    copied = await (await item.content["text/plain"]).text();
  });
  const operation = copyAiInstructions(pending, { write, writeText: mock() } as unknown as Clipboard, Item as unknown as typeof ClipboardItem);
  expect(write).toHaveBeenCalledTimes(1);
  resolve("fake instructions");
  expect(await operation).toBe(true);
  expect(copied).toBe("fake instructions");
});

it("handles old browsers, clipboard denial, and retry with the existing text", async () => {
  const writeText = mock(async () => {});
  const clipboard = { writeText, write: mock() };
  expect(await copyAiInstructions(Promise.resolve("first"), clipboard, undefined)).toBe(true);
  expect(writeText).toHaveBeenCalledWith("first");
  expect(await copyAiInstructions("retry", clipboard, undefined)).toBe(true);
  expect(writeText).toHaveBeenCalledWith("retry");
  expect(await copyAiInstructions("secret", undefined, undefined)).toBe(false);
  expect(await copyAiInstructions("secret", { ...clipboard, writeText: async () => { throw new Error("denied"); } }, undefined)).toBe(false);
  expect(await copyAiInstructions(Promise.reject(new Error("offline")), undefined, undefined)).toBe(false);
});
