import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 300;

type RequestBody = {
  model?: string;
  prompt?: string;
  aspectRatio?: string;
  resolution?: string;
  quality?: string;
};

const MAX_REFERENCE_IMAGES = 6;
const MAX_REFERENCE_BYTES = 4 * 1024 * 1024;

const baseUrl = () => (process.env.TUDOU_BASE_URL || "https://api.ai-tudou.net/v1").replace(/\/$/, "");
const nativeBaseUrl = () => (process.env.TUDOU_NATIVE_BASE_URL || baseUrl().replace(/\/v1$/i, "")).replace(/\/$/, "");

function imageDataUrl(value: unknown, mimeType = "image/png") {
  if (typeof value !== "string") return null;
  return value.startsWith("data:image/") ? value : `data:${mimeType};base64,${value}`;
}

function imageDataFromContent(content: unknown): string[] {
  const results: string[] = [];
  const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  const dataUrlPattern = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/g;
  for (const match of text.matchAll(dataUrlPattern)) results.push(`data:${match[1]};base64,${match[2]}`);
  return results;
}

type GeminiPart = {
  thought?: boolean;
  text?: string;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mimeType?: string; data?: string };
};
type GeminiResult = { candidates?: Array<{ content?: { parts?: GeminiPart[] } }> };

function imageDataFromGemini(result: unknown): string[] {
  const images: string[] = [];
  const parts = (result as GeminiResult)?.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    if (part?.thought) continue;
    const inline = part?.inlineData || part?.inline_data;
    if (inline?.data) {
      const image = imageDataUrl(inline.data, inline.mimeType || "image/png");
      if (image) images.push(image);
    }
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

function valueOrUndefined(value: FormDataEntryValue | null) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

async function readRequest(request: Request) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("multipart/form-data")) {
    return { body: await request.json() as RequestBody, files: [] as File[] };
  }

  const form = await request.formData();
  const files = form.getAll("images").filter((item): item is File => item instanceof File && item.size > 0);
  return {
    body: {
      model: valueOrUndefined(form.get("model")),
      prompt: valueOrUndefined(form.get("prompt")),
      aspectRatio: valueOrUndefined(form.get("aspectRatio")),
      resolution: valueOrUndefined(form.get("resolution")),
      quality: valueOrUndefined(form.get("quality")),
    },
    files,
  };
}

async function callProvider(body: RequestBody, files: File[], requestApiKey?: string) {
  // Prefer the key supplied for this request. It is intentionally never persisted.
  const apiKey = requestApiKey?.trim() || process.env.TUDOU_API_KEY;
  if (!apiKey) throw new Error("请先在页面右侧粘贴土豆 API Key，再点击生成图片。");
  if (files.length > MAX_REFERENCE_IMAGES) throw new Error(`最多上传 ${MAX_REFERENCE_IMAGES} 张图片。`);
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > MAX_REFERENCE_BYTES) throw new Error("上传图片总大小不能超过 4MB，请换小一点的图片后重试。");
  for (const file of files) {
    if (!file.type.startsWith("image/")) throw new Error("只能上传图片文件。");
  }

  const isGpt = body.model === "gpt-image-2-all";
  const resolution = String(body.resolution || "1k").toLowerCase();
  const model = isGpt
    ? (process.env.TUDOU_GPT_IMAGE_MODEL || "gpt-image-2-all")
    : (resolution === "1k" ? (process.env.TUDOU_IMAGE_MODEL || "gemini-3.1-flash-image-preview") : `gemini-3.1-flash-image-preview-${resolution}`);
  const headers = { Authorization: `Bearer ${apiKey}` };
  const prompt = body.prompt?.trim() || "";
  let response: Response;

  if (isGpt && files.length > 0) {
    const endpoint = process.env.TUDOU_GPT_IMAGE_EDIT_ENDPOINT || `${baseUrl()}/images/edits`;
    const form = new FormData();
    form.append("model", model);
    form.append("prompt", prompt);
    form.append("response_format", "b64_json");
    form.append("size", body.aspectRatio || "1:1");
    form.append("quality", body.quality || "high");
    form.append("resolution", resolution);
    for (const file of files) form.append("image", file, file.name || "reference-image.png");
    response = await fetch(endpoint, { method: "POST", headers, body: form, signal: AbortSignal.timeout(240_000) });
  } else {
    const endpoint = isGpt
      ? (resolution === "4k" ? (process.env.TUDOU_GPT_IMAGE_ASYNC_ENDPOINT || `${baseUrl()}/images/generations/async`) : (process.env.TUDOU_GPT_IMAGE_ENDPOINT || `${baseUrl()}/images/generations`))
      : (process.env.TUDOU_GEMINI_NATIVE_ENDPOINT || `${nativeBaseUrl()}/v1beta/models/${model}:generateContent`);
    let payload: Record<string, unknown>;

    if (isGpt) {
      payload = { model, prompt, size: body.aspectRatio || "1:1", resolution, quality: body.quality || "high" };
    } else {
      const imageParts = await Promise.all(files.map(async (file) => ({
        inlineData: {
          mimeType: file.type || "image/png",
          data: Buffer.from(await file.arrayBuffer()).toString("base64"),
        },
      })));
      const instruction = files.length > 0
        ? `${prompt}\n\n请以用户上传的图片为参考进行修改，尽量保留主体身份和关键细节，直接返回生成图片，不要返回解释文字。`
        : `${prompt}\n\n请直接生成图片，不要返回解释或文字。`;
      payload = {
        contents: [{ role: "user", parts: [...imageParts, { text: instruction }] }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          imageConfig: { aspectRatio: body.aspectRatio || "1:1", imageSize: resolution.toUpperCase() },
        },
      };
    }
    response = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(240_000),
    });
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(responseError(result, `土豆平台返回 ${response.status} 错误。`));

  const images: string[] = [];
  if (isGpt && files.length === 0 && resolution === "4k") {
    const taskId = result?.data?.id || result?.task_id || result?.id;
    if (!taskId) throw new Error("4K 图片任务已提交，但没有拿到 task_id。");
    const finalResult = await pollTask(taskId, apiKey);
    const taskImages = finalResult?.data?.result?.images || finalResult?.result?.images || [];
    for (const item of taskImages) if (typeof item?.url === "string") images.push(item.url);
  } else if (isGpt && Array.isArray(result?.data)) {
    for (const item of result.data) {
      const image = imageDataUrl(item?.b64_json, item?.mime_type || "image/png");
      if (image) images.push(image);
      else if (typeof item?.url === "string") images.push(item.url);
    }
  }
  if (images.length === 0 && !isGpt) images.push(...imageDataFromGemini(result));
  if (images.length === 0 && result?.choices?.[0]?.message) images.push(...imageDataFromContent(result.choices[0].message.content));
  if (images.length === 0) throw new Error("接口返回成功，但没有找到图片数据，请检查土豆平台的模型路由或返回格式。");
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
  throw new Error("图片生成等待时间较长，请稍后重试或降低清晰度。");
}

export async function POST(request: Request) {
  try {
    const { body, files } = await readRequest(request);
    if (!body.prompt?.trim()) return NextResponse.json({ error: "请先写下你想怎么生成或修改图片。" }, { status: 400 });
    const requestApiKey = request.headers.get("x-tudou-api-key") || undefined;
    const images = await callProvider(body, files, requestApiKey);
    return NextResponse.json({ images });
  } catch (error) {
    const message = error instanceof Error ? error.message : "生成失败，请稍后再试。";
    const status = /上传|只能|最多|大小|请先/.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
