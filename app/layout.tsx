import type { Metadata } from "next";
import { Geist, Press_Start_2P } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const pressStart = Press_Start_2P({
  weight: "400",
  variable: "--font-pixel",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://flappychilku.vercel.app"),
  title: "Flappy Chilku",
  description: "A flappy bird remake — tap, click or press space to fly!",
  openGraph: {
    title: "Flappy Chilku",
    description: "Tap to fly, dodge the pipes and climb the leaderboard.",
    url: "/",
    type: "website",
  },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${pressStart.variable} h-full antialiased`}
      style={{ colorScheme: "dark", backgroundColor: "#0A1A0A" }}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
