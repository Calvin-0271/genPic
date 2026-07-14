import { NextResponse } from "next/server";

type RequestBody = {
  model?: string;
  prompt?: string;
  aspectRatio?: string;
  resolution?: string;
  quality?: string;
};

const baseUrl = () => (process.env.TUDOU_BASE_URL || "https://api.ai-tudou.net/v1").replace(/\/$/, "");
const nativeBaseUrl = () => (process.env.TUDOU_NATIVE_BASE_URL || baseUrl().replace(/\/v1$/i, "")).replace(/\/$/, "");

function imageDataFromContent(content: unknown): string[] {
  const results: string[] = [];
  const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  const dataUrlPattern = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/g;
  for (const match of text.matchAll(dataUrlPattern)) results.push(`data:${match[1]};base64,${match[2]}`);
  return results;
}

type GeminiPart = { thought?: boolean; text?: string; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mimeType?: string; data?: string } };
type GeminiResult = { candidates?: Array<{ content?: { parts?: GeminiPart[] } }> };

function imageDataFromGemini(result: unknown): string[] {
  const images: string[] = [];
  const parts = (result as GeminiResult)?.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    if (part?.thought) continue;
    const inline = part?.inlineData || part?.inline_data;
    if (inline?.data) images.push(`data:${inline.mimeType || "image/png"};base64,${inline.data}`);
    if (typeof part?.text === "string") images.push(...imageDataFromContent(part.text));
  }
  return images;
}

function responseError(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object" && "error" in payload) {
    const error = (payload as { error?: { message?: string } | string }).error;
    return typeof error === "string" ? error : (error && typeof error === "object" ? error.message : fallback) || fallback;
  }
  return fallback;
}

async function callProvider(body: RequestBody) {
  const apiKey = process.env.TUDOU_API_KEY;
  if (!apiKey) throw new Error("还没有配置土豆平台密钥。请在云端环境变量里填写 TUDOU_API_KEY。");
  const isGpt = body.model === "gpt-image-2-all";
  const resolution = String(body.resolution || "1k").toLowerCase();
  const model = isGpt ? (process.env.TUDOU_GPT_IMAGE_MODEL || "gpt-image-2-all") : (resolution === "1k" ? (process.env.TUDOU_IMAGE_MODEL || "gemini-3.1-flash-image-preview") : `gemini-3.1-flash-image-preview-${resolution}`);
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const endpoint = isGpt ? (resolution === "4k" ? (process.env.TUDOU_GPT_IMAGE_ASYNC_ENDPOINT || `${baseUrl()}/images/generations/async`) : (process.env.TUDOU_GPT_IMAGE_ENDPOINT || `${baseUrl()}/images/generations`)) : (process.env.TUDOU_GEMINI_NATIVE_ENDPOINT || `${nativeBaseUrl()}/v1beta/models/${model}:generateContent`);
  let payload: Record<string, unknown>;

  if (isGpt) {
    payload = { model, prompt: body.prompt, size: body.aspectRatio || "1:1", resolution, quality: body.quality || "high" };
    payload = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
  } else {
    payload = { contents: [{ role: "user", parts: [{ text: `${body.prompt}\n\n请直接生成图片，不要返回解释或文字。` }] }], generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: body.aspectRatio || "1:1", imageSize: resolution.toUpperCase() } } };
  }

  const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(240_000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(responseError(result, `土豆平台返回了 ${response.status} 错误。`));

  const images: string[] = [];
  if (isGpt && endpoint.endsWith("/async")) {
    const taskId = result?.data?.id || result?.task_id || result?.id;
    if (!taskId) throw new Error("4K 图片任务已提交，但没有拿到 task_id。");
    const finalResult = await pollTask(taskId, apiKey);
    const taskImages = finalResult?.data?.result?.images || finalResult?.result?.images || [];
    for (const item of taskImages) {
      const url = Array.isArray(item?.url) ? item.url[0] : item?.url;
      if (typeof url === "string") images.push(url);
    }
  } else if (isGpt && Array.isArray(result?.data)) {
    for (const item of result.data) {
      if (typeof item?.b64_json === "string") images.push(`data:image/png;base64,${item.b64_json}`);
      else if (typeof item?.url === "string") images.push(item.url);
    }
  }
  if (images.length === 0 && !isGpt) images.push(...imageDataFromGemini(result));
  if (images.length === 0 && result?.choices?.[0]?.message) images.push(...imageDataFromContent(result.choices[0].message.content));
  if (images.length === 0) throw new Error("接口返回成功，但没有找到图片数据。请检查土豆平台的模型路由或返回格式。");
  return images;
}

async function pollTask(taskId: string, apiKey: string) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  for (let attempt = 0; attempt < 36; attempt += 1) {
    const response = await fetch(`${baseUrl()}/tasks/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(30_000) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(responseError(result, `查询图片任务失败（${response.status}）。`));
    const data = result?.data || result;
    if (data?.status === "completed") return result;
    if (data?.status === "failed") throw new Error(data?.error?.message || "土豆平台图片任务失败。");
    await new Promise((resolve) => setTimeout(resolve, 4_000));
  }
  throw new Error("图片生成等待时间较长，请稍后重新查看或降低清晰度。");
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as RequestBody;
    if (!body.prompt?.trim()) return NextResponse.json({ error: "请先描述你想生成的图片。" }, { status: 400 });
    const images = await callProvider(body);
    return NextResponse.json({ images });
  } catch (error) {
    const message = error instanceof Error ? error.message : "生成失败，请稍后再试。";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
