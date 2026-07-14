import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "画布 / Canvas · AI 图片工作室",
  description: "用自然语言生成你的下一张图片。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
