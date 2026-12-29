import type { Metadata } from "next";
import { Schibsted_Grotesk } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const font = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font" });

export const metadata: Metadata = { title: "Support desk", description: "Review what the support agent decided." };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" className={font.variable}><body>{children}</body></html>;
}
