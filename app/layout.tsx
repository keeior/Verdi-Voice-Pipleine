import type { Metadata } from 'next';
import { Bricolage_Grotesque, Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  variable: '--font-display',
  weight: ['500', '600', '700'],
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-sans',
  weight: ['400', '500', '600', '700'],
});

const jetbrains = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  weight: ['400', '500'],
});

export const metadata: Metadata = {
  title: 'Verdi Voice Agent — Agricultural Voice Intelligence Powered by Dhuku',
  description:
    'Sleek agricultural Shona voice intelligence and translation studio powered by Dhuku unified voice pipeline.',
  openGraph: {
    title: 'Verdi Voice Agent — Agricultural Voice Intelligence Powered by Dhuku',
    description:
      'Sleek agricultural Shona voice intelligence and translation studio powered by Dhuku unified voice pipeline.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Verdi Voice Agent — Agricultural Voice Intelligence Powered by Dhuku',
    description:
      'Sleek agricultural Shona voice intelligence and translation studio powered by Dhuku unified voice pipeline.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${bricolage.variable} ${jakarta.variable} ${jetbrains.variable}`}
    >
      <body
        suppressHydrationWarning
        className="min-h-screen bg-[#070D09] text-[#ECF3EE] selection:bg-emerald-500/30 selection:text-emerald-200"
      >
        {children}
      </body>
    </html>
  );
}
