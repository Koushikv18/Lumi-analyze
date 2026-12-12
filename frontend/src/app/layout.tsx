import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Lumi-Analyze — Event & Data Analyzer",
  description:
    "Understand event registrations, colleges, and tabular files in seconds directly in your browser.",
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
