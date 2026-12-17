import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "rPPG 心拍数リアルタイムデモ",
  description:
    "Webカメラ映像とMediaPipe頬ROI抽出・POS法によるリアルタイム心拍数(BPM)モニタリングデモ",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-x-hidden">
        {children}
      </body>
    </html>
  );
}
