"use client";
/* eslint-disable @next/next/no-img-element -- model results are data URLs or provider URLs. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, DragEvent, KeyboardEvent } from "react";

type Model = "gpt-image-2-all" | "gemini-3.1-flash-image-preview";
type Message = {
  id: number;
  role: "assistant" | "user";
  text: string;
  images?: string[];
  referenceNames?: string[];
  error?: boolean;
};
type ReferenceImage = {
  id: string;
  file: File;
  preview: string;
};

const starterMessage = "上传一张照片，告诉我想怎么改；也可以不传图片，直接描述你想创造的画面。";
const modelOptions: { value: Model; label: string; description: string; badge: string }[] = [
  { value: "gpt-image-2-all", label: "GPT Image 2", description: "细节保留与文字表现更稳", badge: "精准" },
  { value: "gemini-3.1-flash-image-preview", label: "Gemini", description: "风格变化与创意更灵活", badge: "灵感" },
];
type HistoryRecord = {
  id: string;
  updatedAt: number;
  messages: Message[];
};

const HISTORY_DB_NAME = "xiaojin-ai-paint-studio";
const HISTORY_STORE_NAME = "conversations";
const HISTORY_TTL = 7 * 24 * 60 * 60 * 1000;

function openHistoryDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(HISTORY_DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(HISTORY_STORE_NAME, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("history-db-open-failed"));
  });
}

async function loadRecentHistory() {
  if (typeof indexedDB === "undefined") return [] as HistoryRecord[];
  const db = await openHistoryDb();
  return new Promise<HistoryRecord[]>((resolve, reject) => {
    const records: HistoryRecord[] = [];
    const transaction = db.transaction(HISTORY_STORE_NAME, "readwrite");
    const store = transaction.objectStore(HISTORY_STORE_NAME);
    const cursorRequest = store.openCursor();
    const cutoff = Date.now() - HISTORY_TTL;
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) {
        db.close();
        resolve(records.sort((a, b) => b.updatedAt - a.updatedAt));
        return;
      }
      const record = cursor.value as HistoryRecord;
      if (record.updatedAt >= cutoff) records.push(record);
      else cursor.delete();
      cursor.continue();
    };
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error("history-db-read-failed")); };
  });
}

async function saveHistory(record: HistoryRecord) {
  if (typeof indexedDB === "undefined") return;
  const db = await openHistoryDb();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(HISTORY_STORE_NAME, "readwrite");
    transaction.objectStore(HISTORY_STORE_NAME).put(record);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error("history-db-save-failed")); };
  });
}

export default function Home() {
  const [model, setModel] = useState<Model>("gpt-image-2-all");
  const [prompt, setPrompt] = useState("");
  const [messages, setMessages] = useState<Message[]>([
    { id: 1, role: "assistant", text: starterMessage },
  ]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [referenceImages, setReferenceImages] = useState<ReferenceImage[]>([]);
  const [showSettings, setShowSettings] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [copiedImageId, setCopiedImageId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState(() => String(Date.now()));
  const [historyItems, setHistoryItems] = useState<HistoryRecord[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [tudouApiKey, setTudouApiKey] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState({
    aspectRatio: "1:1",
    resolution: "1k",
    quality: "high",
  });

  const selectedModel = useMemo(
    () => modelOptions.find((item) => item.value === model) ?? modelOptions[0],
    [model],
  );

  useEffect(() => {
    let cancelled = false;
    void loadRecentHistory()
      .then((records) => {
        if (!cancelled) setHistoryItems(records);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setHistoryReady(true);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!historyReady || messages.length <= 1) return;
    const record = { id: conversationId, updatedAt: Date.now(), messages };
    void saveHistory(record)
      .then(() => setHistoryItems((current) => [record, ...current.filter((item) => item.id !== record.id)].sort((a, b) => b.updatedAt - a.updatedAt)))
      .catch(() => undefined);
  }, [conversationId, historyReady, messages]);

  function updateSetting(key: keyof typeof settings, value: string) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function prepareImage(file: File) {
    return new Promise<File>((resolve, reject) => {
      if (!file.type.startsWith("image/")) {
        reject(new Error("只能上传图片文件。"));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("图片读取失败，请重新选择。"));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error("图片格式无法读取，请换一张图片。"));
        image.onload = () => {
          const maxEdge = 1600;
          const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            if (!blob) {
              reject(new Error("图片压缩失败，请重新选择。"));
              return;
            }
            resolve(new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" }));
          }, "image/jpeg", 0.86);
        };
        image.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(files: File[]) {
    const selected = files.slice(0, 6 - referenceImages.length);
    if (selected.length === 0) return;
    try {
      const prepared = await Promise.all(selected.map(prepareImage));
      setReferenceImages((current) => [
        ...current,
        ...prepared.map((file) => ({
          id: `${Date.now()}-${file.name}-${Math.random()}`,
          file,
          preview: URL.createObjectURL(file),
        })),
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: Date.now(),
          role: "assistant",
          error: true,
          text: error instanceof Error ? error.message : "图片读取失败，请重试。",
        },
      ]);
    }
  }

  async function handleImageSelection(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files || []);
    event.target.value = "";
    await addFiles(selected);
  }

  async function handlePromptPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const imageFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (imageFiles.length === 0) return;

    event.preventDefault();
    const pastedText = event.clipboardData.getData("text/plain");
    if (pastedText) setPrompt((current) => `${current}${pastedText}`);
    await addFiles(imageFiles);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    void addFiles(Array.from(event.dataTransfer.files));
  }

  function removeReferenceImage(id: string) {
    setReferenceImages((current) => {
      const target = current.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.preview);
      return current.filter((item) => item.id !== id);
    });
  }

  function startNewConversation() {
    referenceImages.forEach((item) => URL.revokeObjectURL(item.preview));
    setReferenceImages([]);
    setConversationId(String(Date.now()));
    setMessages([{ id: Date.now(), role: "assistant", text: starterMessage }]);
    setPrompt("");
  }

  function openConversation(record: HistoryRecord) {
    referenceImages.forEach((item) => URL.revokeObjectURL(item.preview));
    setReferenceImages([]);
    setConversationId(record.id);
    setMessages(record.messages);
    setPrompt("");
    setHistoryOpen(false);
  }

  async function copyImage(image: string, imageId: string) {
    try {
      const clipboard = navigator.clipboard;
      const ClipboardItemConstructor = window.ClipboardItem;
      if (!clipboard?.write || !ClipboardItemConstructor) {
        throw new Error("clipboard-unavailable");
      }

      const response = await fetch(image);
      if (!response.ok) throw new Error("image-fetch-failed");
      const sourceBlob = await response.blob();
      const mimeType = sourceBlob.type.startsWith("image/") ? sourceBlob.type : "image/png";
      const blob = sourceBlob.type === mimeType
        ? sourceBlob
        : new Blob([sourceBlob], { type: mimeType });
      await clipboard.write([new ClipboardItemConstructor({ [mimeType]: blob })]);
      setCopiedImageId(imageId);
      window.setTimeout(() => {
        setCopiedImageId((current) => current === imageId ? null : current);
      }, 1800);
    } catch {
      setMessages((current) => [
        ...current,
        {
          id: Date.now(),
          role: "assistant",
          error: true,
          text: "当前浏览器不允许直接复制图片，请点击“下载原图”后复制。",
        },
      ]);
    }
  }

  async function generateImage() {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || isGenerating) return;

    const imagesToSend = [...referenceImages];
    setMessages((current) => [
      ...current,
      {
        id: Date.now(),
        role: "user",
        text: cleanPrompt,
        referenceNames: imagesToSend.map((item) => item.file.name),
      },
    ]);
    setPrompt("");
    setReferenceImages([]);
    setIsGenerating(true);

    try {
      const form = new FormData();
      form.append("model", model);
      form.append("prompt", cleanPrompt);
      form.append("aspectRatio", settings.aspectRatio);
      form.append("resolution", settings.resolution);
      form.append("quality", settings.quality);
      imagesToSend.forEach((item) => form.append("images", item.file, item.file.name));

      const response = await fetch("/api/generate", {
        method: "POST",
        headers: tudouApiKey.trim() ? { "X-Tudou-Api-Key": tudouApiKey.trim() } : undefined,
        body: form,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "生成失败，请稍后再试。");

      setMessages((current) => [
        ...current,
        {
          id: Date.now() + 1,
          role: "assistant",
          text: `完成啦，使用的是 ${selectedModel.label}。可以直接保存，也可以把结果再次上传继续修改。`,
          images: result.images,
        },
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: Date.now() + 1,
          role: "assistant",
          error: true,
          text: error instanceof Error ? error.message : "生成失败，请检查配置后重试。",
        },
      ]);
    } finally {
      imagesToSend.forEach((item) => URL.revokeObjectURL(item.preview));
      setTudouApiKey("");
      setIsGenerating(false);
    }
  }

  function handlePromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void generateImage();
    }
  }

  return (
    <main className="app-shell">
      <div className="sky-glow" aria-hidden="true" />
      <div className="meadow-glow" aria-hidden="true" />
      <div className="flower-glow flower-one" aria-hidden="true" />
      <div className="flower-glow flower-two" aria-hidden="true" />

      <header className="site-header">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">小金</div>
          <div>
            <div className="brand-name">小金的AI画坊</div>
            <div className="brand-caption">XIAOJIN AI PAINT STUDIO</div>
          </div>
        </div>
        <div className="header-actions">
          <span className="api-status"><i /> 图像服务已连接</span>
          <button className="ghost-button history-button" onClick={() => setHistoryOpen((value) => !value)}>历史会话</button>
          <button className="ghost-button" onClick={startNewConversation}>＋ 新创作</button>
          <button className="settings-toggle" onClick={() => setShowSettings((value) => !value)}>
            {showSettings ? "收起设置" : "打开设置"}
          </button>
        </div>
      </header>

      {historyOpen && (
        <aside className="history-panel">
          <div className="history-heading">
            <div>
              <span>最近 7 天</span>
              <h2>历史会话</h2>
            </div>
            <button type="button" onClick={() => setHistoryOpen(false)} aria-label="关闭历史会话">×</button>
          </div>
          {historyItems.length === 0 ? (
            <p className="history-empty">还没有保存的会话。</p>
          ) : (
            <div className="history-list">
              {historyItems.map((record) => {
                const preview = record.messages.find((message) => message.role === "user")?.text || "未命名会话";
                return (
                  <button type="button" className="history-item" key={record.id} onClick={() => openConversation(record)}>
                    <strong>{preview}</strong>
                    <small>{new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(record.updatedAt)}</small>
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      )}

      <section className={`studio-layout ${showSettings ? "" : "settings-hidden"}`}>
        <section className="conversation-card">
          <div className="conversation-scroll">
            <div className="message-list">
              {messages.map((message) => (
                <div className={`message-row ${message.role}`} key={message.id}>
                  {message.role === "assistant" && <div className="avatar assistant-avatar">✦</div>}
                  <div className={`message-bubble ${message.error ? "error-bubble" : ""}`}>
                    <p>{message.text}</p>
                    {message.referenceNames && message.referenceNames.length > 0 && (
                      <div className="message-references">
                        {message.referenceNames.map((name) => <span key={name}>图片 · {name}</span>)}
                      </div>
                    )}
                    {message.images && (
                      <div className={`image-grid count-${message.images.length}`}>
                        {message.images.map((image, index) => (
                          <div className="result-card" key={`${image.slice(0, 20)}-${index}`}>
                            <img src={image} alt={`生成结果 ${index + 1}`} />
                            <div className="result-overlay">
                              <span>作品 {index + 1}</span>
                              <button
                                type="button"
                                onClick={() => void copyImage(image, `${message.id}-${index}`)}
                              >
                                {copiedImageId === `${message.id}-${index}` ? "已复制 ✓" : "复制图片"}
                              </button>
                              <a href={image} download={`qingye-${Date.now()}-${index + 1}.png`} target="_blank" rel="noreferrer">
                                下载原图 ↓
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {message.role === "user" && <div className="avatar user-avatar">我</div>}
                </div>
              ))}

              {isGenerating && (
                <div className="message-row assistant">
                  <div className="avatar assistant-avatar">✦</div>
                  <div className="message-bubble loading-bubble">
                    <span className="loading-orb" />
                    <p>正在把你的想法画出来，请稍等片刻…</p>
                  </div>
                </div>
              )}
            </div>

          </div>

          <div className="composer-wrap">
            <div
              className={`composer ${isDragging ? "is-dragging" : ""}`}
              onDragEnter={(event) => { event.preventDefault(); setIsDragging(true); }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
            >
              <input
                ref={fileInputRef}
                className="file-input"
                type="file"
                accept="image/*"
                multiple
                onChange={handleImageSelection}
              />

              {referenceImages.length > 0 && (
                <div className="reference-strip">
                  {referenceImages.map((item) => (
                    <div className="reference-thumb" key={item.id}>
                      <img src={item.preview} alt={item.file.name} />
                      <button type="button" onClick={() => removeReferenceImage(item.id)} aria-label={`移除 ${item.file.name}`}>×</button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="add-more-reference"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={referenceImages.length >= 6}
                  >
                    ＋
                  </button>
                </div>
              )}

              <textarea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onPaste={handlePromptPaste}
                onKeyDown={handlePromptKeyDown}
                placeholder={referenceImages.length > 0 ? "告诉我想怎么修改这些图片…" : "描述想生成的画面，或先上传一张照片…"}
                aria-label="图片创作要求"
                rows={3}
              />

              <div className="composer-bottom">
                <div className="composer-actions">
                  <button
                    type="button"
                    className="upload-button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isGenerating || referenceImages.length >= 6}
                  >
                    <span>＋</span> 上传图片
                  </button>
                  <span className="composer-hint">
                    {referenceImages.length > 0 ? `已添加 ${referenceImages.length} 张参考图` : "支持 Ctrl + V 粘贴图片，也可以拖入"}
                  </span>
                </div>
                <button
                  className="generate-button"
                  disabled={!prompt.trim() || !tudouApiKey.trim() || isGenerating}
                  onClick={() => void generateImage()}
                >
                  {isGenerating ? "正在创作…" : referenceImages.length > 0 ? "开始改图" : "生成图片"}
                  <span>→</span>
                </button>
              </div>
            </div>
            <div className="composer-footnote">按 Enter 发送，Shift + Enter 换行 · 图片仅在生成时发送给模型</div>
          </div>
        </section>

        {showSettings && (
          <aside className="settings-panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">创作偏好</span>
                <h2>这次想怎么画？</h2>
              </div>
              <span className="panel-spark">✦</span>
            </div>

            <div className="setting-group">
              <div className="setting-title">本次使用的土豆密钥</div>
              <div className="api-key-field">
                <input
                  type="password"
                  value={tudouApiKey}
                  onChange={(event) => setTudouApiKey(event.target.value)}
                  placeholder="粘贴 TUDOU API Key"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="本次使用的土豆 API Key"
                />
                <span aria-hidden="true">•••</span>
              </div>
              <p className="api-key-note">只在本次打开页面期间保存在内存中，不写入 GitHub、历史会话或浏览器存储。</p>
            </div>

            <div className="setting-divider" />

            <div className="setting-group">
              <div className="setting-title">选择模型</div>
              <div className="model-list">
                {modelOptions.map((option) => (
                  <button
                    className={`model-option ${model === option.value ? "selected" : ""}`}
                    key={option.value}
                    onClick={() => setModel(option.value)}
                    aria-pressed={model === option.value}
                  >
                    <span className="model-symbol">{option.value.startsWith("gpt") ? "G" : "✦"}</span>
                    <span className="model-copy">
                      <strong>{option.label}</strong>
                      <small>{option.description}</small>
                    </span>
                    <b>{option.badge}</b>
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-divider" />

            <div className="setting-group">
              <div className="setting-title">画面比例</div>
              <div className="ratio-grid">
                {["1:1", "4:3", "3:4", "16:9", "9:16"].map((ratio) => (
                  <button
                    className={`ratio-option ${settings.aspectRatio === ratio ? "selected" : ""}`}
                    key={ratio}
                    onClick={() => updateSetting("aspectRatio", ratio)}
                    aria-pressed={settings.aspectRatio === ratio}
                  >
                    <span className={`ratio-shape ratio-${ratio.replace(":", "-")}`} />
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            <div className="select-grid">
              <label>
                <span>清晰度</span>
                <select value={settings.resolution} onChange={(event) => updateSetting("resolution", event.target.value)}>
                  <option value="1k">1K · 日常</option>
                  <option value="2k">2K · 清晰</option>
                  <option value="4k">4K · 超清</option>
                </select>
              </label>
              <label>
                <span>质量</span>
                <select value={settings.quality} onChange={(event) => updateSetting("quality", event.target.value)}>
                  <option value="high">高质量</option>
                  <option value="medium">标准</option>
                  <option value="low">快速</option>
                </select>
              </label>
            </div>

            <div className="panel-tip">
              <span>小提示</span>
              <p>改图时可以写清楚“哪些要保留、哪些要变化”，效果会更稳定。</p>
            </div>

            <div className="nature-signature" aria-hidden="true">
              <span className="hill hill-back" />
              <span className="hill hill-front" />
              <span className="sun" />
            </div>
          </aside>
        )}
      </section>
    </main>
  );
}
