"use client";
/* eslint-disable @next/next/no-img-element -- model results are data URLs or short-lived provider URLs. */

import { useMemo, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent } from "react";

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

const examples = [
  "一只戴黄色雨衣的小狗，在雨后的上海街头散步，电影感",
  "把我们的旅行照变成温柔的日系杂志封面，保留人物五官",
  "一张适合发朋友圈的春日野餐插画，奶油色和绿色为主",
  "做一个简洁高级的产品海报，留出右侧文字空间",
];

const modelOptions: { value: Model; label: string; description: string }[] = [
  { value: "gpt-image-2-all", label: "GPT Image 2", description: "细节与文字更稳" },
  { value: "gemini-3.1-flash-image-preview", label: "Gemini", description: "风格与创意更灵活" },
];

export default function Home() {
  const [model, setModel] = useState<Model>("gpt-image-2-all");
  const [prompt, setPrompt] = useState("");
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 1,
      role: "assistant",
      text: "你好呀，我可以帮你把脑海里的画面变成图片。告诉我你想画什么，也可以直接点下面的灵感开始。",
    },
  ]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [referenceImages, setReferenceImages] = useState<ReferenceImage[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showSettings, setShowSettings] = useState(true);
  const [settings, setSettings] = useState({
    aspectRatio: "1:1",
    resolution: "1k",
    quality: "high",
  });

  const selectedModel = useMemo(
    () => modelOptions.find((item) => item.value === model) ?? modelOptions[0],
    [model],
  );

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

  async function handleImageSelection(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files || []).slice(0, 6 - referenceImages.length);
    event.target.value = "";
    if (selected.length === 0) return;

    try {
      const prepared = await Promise.all(selected.map(prepareImage));
      setReferenceImages((current) => [
        ...current,
        ...prepared.map((file) => ({ id: `${Date.now()}-${file.name}-${Math.random()}`, file, preview: URL.createObjectURL(file) })),
      ]);
    } catch (error) {
      setMessages((current) => [...current, { id: Date.now(), role: "assistant", error: true, text: error instanceof Error ? error.message : "图片读取失败，请重试。" }]);
    }
  }

  function removeReferenceImage(id: string) {
    setReferenceImages((current) => {
      const target = current.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.preview);
      return current.filter((item) => item.id !== id);
    });
  }

  async function generateImage() {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || isGenerating) return;

    const userMessage: Message = { id: Date.now(), role: "user", text: cleanPrompt, referenceNames: referenceImages.map((item) => item.file.name) };
    setMessages((current) => [...current, userMessage]);
    setPrompt("");
    const imagesToSend = [...referenceImages];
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
        body: form,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "生成失败，请稍后再试。");
      setMessages((current) => [
        ...current,
        {
          id: Date.now() + 1,
          role: "assistant",
          text: `完成啦，使用的是 ${selectedModel.label}。你可以保存图片，或者继续告诉我想怎么调整。`,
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
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-mark">✦</div>
          <div>
            <div className="brand-name">画布 / Canvas</div>
            <div className="brand-caption">给灵感一个出口</div>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="section-label">今天</div>
          <button className="new-chat" onClick={() => setMessages([{ id: Date.now(), role: "assistant", text: "新的灵感已经准备好啦。你想从哪里开始？" }])}>
            <span className="plus-icon">＋</span> 开始新的创作
          </button>
        </div>

        <div className="sidebar-section recent-section">
          <div className="section-label">最近的创作</div>
          <button className="history-item active"><span className="history-dot peach" />雨后街角的小狗</button>
          <button className="history-item"><span className="history-dot lavender" />春日野餐插画</button>
          <button className="history-item"><span className="history-dot mint" />旅行杂志封面</button>
        </div>

        <div className="sidebar-footer">
          <div className="status-line"><span className="status-dot" /> 接口已就绪</div>
          <div className="footer-note">你的图片只会在生成时发送给模型<br />我们不会保存你的创作内容。</div>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div className="breadcrumb"><span>我的画布</span><span className="breadcrumb-slash">/</span><strong>新作品</strong></div>
          <button className="settings-toggle" onClick={() => setShowSettings((value) => !value)}>
            <span className="tune-icon">☷</span> {showSettings ? "收起设置" : "打开设置"}
          </button>
        </header>

        <div className="content-grid">
          <div className="chat-column">
            <div className="chat-scroll">
              <div className="welcome-block">
                <p className="eyebrow">AI IMAGE STUDIO <span>·</span> 01</p>
                <h1>把想象，变成<br /><em>看得见的样子。</em></h1>
                <p className="welcome-copy">像聊天一样描述画面。剩下的，交给我。</p>
              </div>

              <div className="message-list">
                {messages.map((message) => (
                  <div className={`message-row ${message.role}`} key={message.id}>
                    {message.role === "assistant" && <div className="avatar assistant-avatar">✦</div>}
                    <div className={`message-bubble ${message.error ? "error-bubble" : ""}`}>
                      <p>{message.text}</p>
                      {message.referenceNames && message.referenceNames.length > 0 && (
                        <div className="message-references">
                          {message.referenceNames.map((name) => <span key={name}>📎 {name}</span>)}
                        </div>
                      )}
                      {message.images && (
                        <div className={`image-grid count-${message.images.length}`}>
                          {message.images.map((image, index) => (
                            <div className="result-card" key={`${image.slice(0, 20)}-${index}`}>
                              <img src={image} alt={`生成结果 ${index + 1}`} />
                              <a className="download-button" href={image} download={`canvas-${Date.now()}-${index + 1}.png`} target="_blank" rel="noreferrer">
                                ↓ 保存图片
                              </a>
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
                    <div className="message-bubble loading-bubble"><span className="loading-orb" /><p>正在把你的想法画出来…</p></div>
                  </div>
                )}
              </div>

              {messages.length === 1 && (
                <div className="inspiration-block">
                  <div className="subtle-label">不知道从哪里开始？试试这些</div>
                  <div className="chips">
                    {examples.map((example) => <button key={example} onClick={() => setPrompt(example)}>{example}</button>)}
                  </div>
                </div>
              )}
            </div>

            <div className="composer-wrap">
              <div className="composer">
                <input ref={fileInputRef} className="file-input" type="file" accept="image/*" multiple onChange={handleImageSelection} />
                {referenceImages.length > 0 && (
                  <div className="reference-strip">
                    {referenceImages.map((item) => (
                      <div className="reference-thumb" key={item.id}>
                        <img src={item.preview} alt={item.file.name} />
                        <button type="button" onClick={() => removeReferenceImage(item.id)} aria-label={`移除 ${item.file.name}`}>×</button>
                      </div>
                    ))}
                  </div>
                )}
                <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} onKeyDown={handlePromptKeyDown} placeholder="描述你想生成的图片…" aria-label="图片描述" rows={3} />
                <div className="composer-bottom">
                  <button type="button" className="upload-button" onClick={() => fileInputRef.current?.click()} disabled={isGenerating || referenceImages.length >= 6}>📎 上传参考图</button>
                  <span className="composer-hint">按 Enter 生成 · Shift + Enter 换行</span>
                  <button className="generate-button" disabled={!prompt.trim() || isGenerating} onClick={() => void generateImage()}>
                    {isGenerating ? "生成中…" : "生成图片"} <span>↗</span>
                  </button>
                </div>
              </div>
              <div className="composer-footnote">AI 生成的内容可能存在偏差，请在使用前检查图片。</div>
            </div>
          </div>

          {showSettings && <aside className="settings-panel">
            <div className="panel-heading"><div><p className="eyebrow">CREATIVE CONTROL</p><h2>生成设置</h2></div><span className="panel-number">02</span></div>
            <div className="setting-group">
              <div className="setting-title">选择模型 <span>ⓘ</span></div>
              <div className="model-list">
                {modelOptions.map((option) => <button className={`model-option ${model === option.value ? "selected" : ""}`} key={option.value} onClick={() => setModel(option.value)}><span className="radio-dot" /><span><strong>{option.label}</strong><small>{option.description}</small></span>{model === option.value && <b>✓</b>}</button>)}
              </div>
            </div>
            <div className="setting-divider" />
            <div className="setting-group">
              <div className="setting-title">画面比例</div>
              <div className="ratio-grid">
                {["1:1", "4:3", "3:4", "16:9", "9:16"].map((ratio) => <button className={`ratio-option ${settings.aspectRatio === ratio ? "selected" : ""}`} key={ratio} onClick={() => updateSetting("aspectRatio", ratio)}><span className={`ratio-shape ratio-${ratio.replace(":", "-")}`} />{ratio}</button>)}
              </div>
            </div>
            <div className="setting-group inline-group"><label htmlFor="resolution">清晰度档位</label><select id="resolution" value={settings.resolution} onChange={(event) => updateSetting("resolution", event.target.value)}><option value="1k">1K · 日常使用</option><option value="2k">2K · 更清晰</option><option value="4k">4K · 超清</option></select></div>
            <div className="setting-group inline-group"><label htmlFor="quality">质量档位</label><select id="quality" value={settings.quality} onChange={(event) => updateSetting("quality", event.target.value)}><option value="high">高质量</option><option value="medium">标准</option><option value="low">快速</option></select></div>
            <div className="panel-tip"><span>✧</span><p>小提示：描述得越具体，结果越接近你的想法。可以说说主体、环境、光线和画面风格。</p></div>
          </aside>}
        </div>
      </section>
    </main>
  );
}
