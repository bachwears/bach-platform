import type { Metadata } from "next";

import { CardPayment } from "../../components/card-payment";

export const metadata: Metadata = {
  title: "Card payment — BACH Wears",
  robots: { index: false, follow: false },
};

export default async function PayPage({ searchParams }: { searchParams: Promise<{ o?: string; r?: string }> }) {
  const { o, r } = await searchParams;
  return (
    <div className="min-h-dvh bg-background">
      <main className="mx-auto max-w-xl px-4 pb-24 pt-16 sm:pt-24">
        <CardPayment orderId={o ?? ""} request={r ?? ""} />
      </main>
    </div>
  );
}
