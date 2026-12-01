import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "GUARDIAN — Vehicle Safety Intelligence",
  description:
    "Local vehicle monitoring, driver awareness and evidence-backed observations.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
