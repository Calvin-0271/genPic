import type { Metadata } from "next";
import "./globals.css";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "https://gen-pic-ecru.vercel.app");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "小金的AI画坊 · AI 生图与改图",
  description: "上传照片，告诉小金想怎么改；也可以从一句话开始创造新画面。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
  openGraph: {
    title: "小金的AI画坊",
    description: "上传照片，告诉小金想怎么改。",
    type: "website",
    images: [{ url: "/cats-bg.png", width: 1731, height: 909, alt: "小金的AI画坊" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "小金的AI画坊",
    description: "AI 生图与改图",
    images: ["/cats-bg.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
