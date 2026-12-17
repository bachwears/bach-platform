import { supabaseServer } from "@bach/supabase/server";
import { PageHeader } from "@bach/ui/components/page-header";

import { Nav } from "../../components/nav";
import { PaymentsConfig } from "../../components/payments-config";
import { PaymentLinks } from "../../components/payment-links";
import { pageUser } from "../../lib/page-user";

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const { order } = await searchParams;
  const supabase = await supabaseServer();
  const user = await pageUser(supabase, "/payments");
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  const allowed = profile?.role === "super_admin";

  return (
    <div className="min-h-dvh bg-background">
      <Nav />
      <main className="mx-auto max-w-3xl space-y-6 p-4 py-8">
        <PageHeader
          icon="payments"
          title="إعدادات الدفع"
          description="طرق الدفع المقبولة بالمحل والموقع، وروابط الدفع بالبطاقة لمبلغ بتحدّده."
        />
        {allowed ? (
          <>
            <PaymentsConfig />
            <PaymentLinks orderNumber={(order ?? "").replace(/\D/g, "")} />
          </>
        ) : (
          <p className="border p-8 text-center text-sm text-muted-foreground">
            بس السوبر أدمن بيقدر يعدّل طرق الدفع — احكيه إذا بدّك تغيير.
          </p>
        )}
      </main>
    </div>
  );
}
