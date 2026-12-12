import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Lumi-Analyze — Local Tabular & Event Intelligence",
  description:
    "Privacy-first local analytics for event registrations and arbitrary CSV, XLSX, and SQLite databases.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
