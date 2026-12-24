import type { Metadata, Viewport } from "next";
import { Handjet, Press_Start_2P } from "next/font/google";
import "./globals.css";

const handjet = Handjet({
  variable: "--font-body",
  subsets: ["latin"],
});

const pressStart = Press_Start_2P({
  weight: "400",
  variable: "--font-arcade",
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

export const viewport: Viewport = { themeColor: "#4EC0CA" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${handjet.variable} ${pressStart.variable} antialiased`}
    >
      <body>{children}</body>
    </html>
  );
}
