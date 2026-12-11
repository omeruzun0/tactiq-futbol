import type { Metadata, Viewport } from "next";
import PwaRegistrar from "@/components/PwaRegistrar";
import "./globals.css";

export const metadata: Metadata = {
  title: "SERT/HIZLI/ÇÖZÜNÜRLÜK | Spor Analiz & Tahmin Motoru",
  description:
    "NBA, EuroLeague ve Futbol için canlı 1xBet baremleri, oyun tarzı eşleşmesi ve taktiksel tahmin uygulaması.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "TactIQ",
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#070b14",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr" className="dark" suppressHydrationWarning>
      <body suppressHydrationWarning className="min-h-screen antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
        <PwaRegistrar />
      </body>
    </html>
  );
}
