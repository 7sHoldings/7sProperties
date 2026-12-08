import type { Metadata } from "next";
import { Toaster } from "sonner";
import "./globals.css";

export const metadata: Metadata = {
  title: "7s Properties",
  description: "Manage rental homes and construction projects with 7s Properties.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
          The app is light only. A phone that had the old dark theme switched on
          keeps '7s-theme' in its storage, so clear it rather than leave a value
          that means nothing but would come back if dark mode ever returned.
        */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                document.documentElement.classList.remove('dark');
                localStorage.removeItem('7s-theme');
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body>
        {children}
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
