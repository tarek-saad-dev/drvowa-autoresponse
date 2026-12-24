import type { Metadata, Viewport } from "next";
import { Cairo } from "next/font/google";
import type { ReactNode } from "react";

import { APP_TAGLINE } from "@/constants/app";
import { appConfig } from "@/lib/config/app";

import "./globals.css";

const cairo = Cairo({
  variable: "--font-cairo",
  subsets: ["arabic", "latin"],
  weight: ["400", "500", "600", "700", "800"],
  display: "swap",
});

const siteUrl = process.env.APP_BASE_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim();

export const metadata: Metadata = {
  ...(siteUrl ? { metadataBase: new URL(siteUrl) } : {}),
  title: {
    default: `${appConfig.name} — ${APP_TAGLINE}`,
    template: `%s | ${appConfig.name}`,
  },
  description: appConfig.description,
  applicationName: appConfig.name,
  // Selected icon can be changed from Super Admin; fallback remains the bundled favicon.
  icons: { icon: [{ url: "/api/brand/assets/icon" }] },
  openGraph: {
    type: "website",
    siteName: appConfig.name,
    title: `${appConfig.name} — ${APP_TAGLINE}`,
    description: appConfig.description,
    locale: "ar_EG",
    ...(siteUrl ? { url: siteUrl } : {}),
    images: [
      {
        url: "/og-image.jpg",
        width: 1024,
        height: 537,
        type: "image/jpeg",
        alt: `${appConfig.name} — ${APP_TAGLINE}`,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `${appConfig.name} — ${APP_TAGLINE}`,
    description: appConfig.description,
    images: ["/og-image.jpg"],
  },
};

export const viewport: Viewport = {
  // Cinematic dark is the default surface; the toggle can still go light.
  themeColor: "#070b09",
};

type RootLayoutProps = Readonly<{
  children: ReactNode;
}>;

// Dark is the default (cinematic direction); only an explicit saved
// choice from the theme toggle overrides it. System preference no
// longer flips a first visit to light.
const themeBootScript = `
  (() => {
    try {
      const saved = localStorage.getItem("drvo-theme");
      const theme = saved === "light" ? "light" : "dark";
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    } catch {
      document.documentElement.dataset.theme = "dark";
      document.documentElement.style.colorScheme = "dark";
    }
  })();
`;

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html
      lang="ar"
      dir="rtl"
      data-theme="dark"
      suppressHydrationWarning
      className={`${cairo.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body className="flex min-h-full flex-col font-sans">{children}</body>
    </html>
  );
}
