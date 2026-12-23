import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Space_Grotesk } from "next/font/google";
import "./globals.css";
import { TabBar } from "@/components/nav/TabBar";
import { CommandPalette } from "@/components/command-palette/CommandPalette";
import { Toaster } from "sonner";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { MotionProvider } from "@/components/ui/motion-provider";

// Self-hosted at build via next/font — no render-blocking Google Fonts
// request, no fallback-font flash. Exposed as CSS vars consumed by
// tailwind fontFamily.sans/mono and the type-role classes in globals.css.
const sans = Space_Grotesk({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Gap Year Planner — Sol",
  description: "the owner's gap year, finalized.",
  icons: { icon: "/favicon.svg" },
};

export const viewport: Viewport = {
  themeColor: "#03050A",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`dark ${sans.variable} ${mono.variable}`}>
      <body className="bg-bg-base font-sans text-text antialiased">
        <QueryProvider>
          <MotionProvider>
            {/* h-dvh + min-h-0 main: tab pages size against a real height
                chain (no calc(100vh-49px) magic numbers downstream). */}
            <div className="flex h-dvh flex-col">
              <TabBar />
              <main className="min-h-0 flex-1">{children}</main>
            </div>
            <CommandPalette />
            <Toaster
              theme="dark"
              position="bottom-right"
              closeButton
              toastOptions={{
                classNames: {
                  toast:
                    "!rounded-lg !border !border-line-strong !bg-bg-panel !font-sans !text-text !shadow-3",
                  title: "!text-[13px] !text-text",
                  description: "!text-xs !text-text-muted",
                  actionButton:
                    "!rounded-md !bg-accent-cyan/10 !font-mono !text-[10px] !uppercase !tracking-[.14em] !text-accent-cyan",
                  cancelButton:
                    "!rounded-md !bg-transparent !font-mono !text-[10px] !uppercase !tracking-[.14em] !text-text-muted",
                  closeButton: "!border-line-strong !bg-bg-panel !text-text-muted",
                },
              }}
            />
          </MotionProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
