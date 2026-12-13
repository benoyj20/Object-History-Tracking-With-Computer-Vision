import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Counterlog", template: "%s · Counterlog" },
  description:
    "Version history for your kitchen counter: what was there, when it changed, and answers checked against that record.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef3e2" },
    { media: "(prefers-color-scheme: dark)", color: "#16211b" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    // suppressHydrationWarning covers only these two elements' own attributes, which browser
    // extensions (Grammarly, ColorZilla, Dark Reader, password managers) add before React
    // loads; mismatches anywhere inside the page are still reported.
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body className="min-h-screen antialiased" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
