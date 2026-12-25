import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

export interface ToolCallEnvelope {
  isError?: boolean;
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

const auxPaneResponseSchema = z
  .object({
    isError: z.boolean().optional(),
  })
  .passthrough();

export function createStudioApp(): App {
  return new App({ name: "Google Flow Studio", version: "2.0.0" }, {});
}

export function extractToolError(res: unknown, fallback = "未知错误"): string {
  if (!res || typeof res !== "object") return fallback;
  const r = res as ToolCallEnvelope;
  const sc = r.structuredContent;
  if (sc && typeof sc === "object") {
    if (sc.error) return String(sc.error);
    if (sc.message) return String(sc.message);
  }
  if (Array.isArray(r.content)) {
    const textPart = r.content.find((c) => c?.type === "text" && typeof c.text === "string")?.text;
    if (textPart) return textPart;
  }
  return fallback;
}

export interface CallServerToolOptions {
  timeout?: number;
}

export async function callServerTool<T = Record<string, unknown>>(
  app: App,
  name: string,
  args: Record<string, unknown> = {},
  options?: CallServerToolOptions
): Promise<{ ok: boolean; isError: boolean; data: T | undefined; raw: ToolCallEnvelope }> {
  const reqOpts =
    options && typeof options.timeout === "number" && options.timeout > 0
      ? { timeout: options.timeout }
      : undefined;
  const raw = (await app.callServerTool(
    {
      name,
      arguments: args,
    },
    reqOpts
  )) as ToolCallEnvelope;
  const sc = raw?.structuredContent as (T & { ok?: boolean }) | undefined;
  const isError = Boolean(raw?.isError || sc?.ok === false);
  return {
    ok: !isError,
    isError,
    data: sc,
    raw,
  };
}

export async function openExternalUrl(
  app: App,
  url: string,
  canOpenLink: boolean
): Promise<void> {
  if (canOpenLink) {
    await app.openLink({ url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export interface ModelContextTextBlock {
  type: "text";
  text: string;
  _meta?: {
    "com.google.antigravity/ui"?: {
      label?: string;
      description?: string;
      group?: { label: string };
    };
  };
}

export async function updateModelContext(
  app: App,
  content: ModelContextTextBlock[],
  structuredContent?: Record<string, unknown>
): Promise<boolean> {
  const typedContent = content as unknown as Parameters<App["updateModelContext"]>[0]["content"];
  try {
    await app.updateModelContext({
      content: typedContent,
      ...(structuredContent ? { structuredContent } : {}),
    });
    return true;
  } catch {
    // Fallback for hosts that strictly enforce text/resource_link modalities and reject structuredContent
    if (structuredContent) {
      try {
        await app.updateModelContext({ content: typedContent });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export async function sendChatMessage(
  app: App,
  text: string
): Promise<{ ok: boolean; isError: boolean }> {
  const clean = String(text || "").trim();
  if (!clean) return { ok: false, isError: true };
  try {
    const res = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: clean }],
    });
    const isError = Boolean(res?.isError);
    return { ok: !isError, isError };
  } catch {
    return { ok: false, isError: true };
  }
}

export async function toggleAuxPane(app: App, filePath: string): Promise<void> {
  const uri = filePath.startsWith("file://") ? filePath : `file://${filePath}`;
  const req = {
    method: "com.google.antigravity/toggle-aux-pane",
    params: { tabType: "fileView", uri },
  } as unknown as Parameters<App["request"]>[0];
  await app.request(req, auxPaneResponseSchema);
}
