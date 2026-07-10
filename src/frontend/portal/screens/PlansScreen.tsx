import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowUpRight, Check, Loader2 } from "lucide-react";
import { api } from "@/lib/apiClient";
import { formatMoney, formatNumber, formatMb, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import type { PortalOverview } from "./OverviewScreen";

type PortalPlan = { id: string; app_key: string; key: string; name: string; price_month: number; trial_days: number; sort: number };

type PortalUsage = {
  items: { app_instance_id: string; captured_at: string; users_count: number | null; storage_mb: number | null; records_count: number | null; app_key: string; app_name: string | null }[];
};

/** Gói dịch vụ: gói đang dùng + các gói khác của app → gửi yêu cầu đổi gói (billing duyệt). */
export default function PlansScreen() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [request, setRequest] = useState<{ subscriptionId: string; fromName: string; plan: PortalPlan } | null>(null);
  const [note, setNote] = useState("");

  const overviewQuery = useQuery({
    queryKey: ["portal", "overview"],
    queryFn: () => api.get<PortalOverview>("/portal/overview"),
    staleTime: 30_000,
  });
  const plansQuery = useQuery({
    queryKey: ["portal", "plans"],
    queryFn: () => api.get<{ items: PortalPlan[] }>("/portal/plans"),
    staleTime: 60_000,
  });
  const usageQuery = useQuery({
    queryKey: ["portal", "usage"],
    queryFn: () => api.get<PortalUsage>("/portal/usage"),
    staleTime: 60_000,
  });

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ ticket_id: string }>("/portal/plan-change-request", {
        subscription_id: request?.subscriptionId,
        to_plan_id: request?.plan.id,
        note: note.trim() || undefined,
      }),
    onSuccess: (r) => {
      toast.success("Đã gửi yêu cầu đổi gói — đội Kairo sẽ liên hệ xác nhận.");
      setRequest(null);
      setNote("");
      void queryClient.invalidateQueries({ queryKey: ["portal", "tickets"] });
      navigate(`/portal/support/${r.ticket_id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  if (overviewQuery.isLoading || plansQuery.isLoading) return <CardListSkeleton count={3} />;
  if (overviewQuery.isError || plansQuery.isError) {
    return (
      <EmptyState
        kind="error"
        description={((overviewQuery.error ?? plansQuery.error) as Error | null)?.message}
        onRetry={() => {
          void overviewQuery.refetch();
          void plansQuery.refetch();
        }}
      />
    );
  }

  const subscriptions = overviewQuery.data?.subscriptions ?? [];
  const plans = plansQuery.data?.items ?? [];
  const usage = usageQuery.data?.items ?? [];

  return (
    <div className="space-y-7">
      {subscriptions.length === 0 && (
        <EmptyState kind="empty" title="Chưa có thuê bao" description="Liên hệ Kairo để được tư vấn gói phù hợp." />
      )}

      {subscriptions.map((sub) => {
        const appPlans = plans.filter((p) => p.app_key === sub.app_key).sort((a, b) => a.sort - b.sort);
        const u = usage.find((x) => x.app_key === sub.app_key);
        const appName = (overviewQuery.data?.instances.find((i) => i.app_key === sub.app_key)?.app_name ?? sub.app_key).split("(")[0].trim();
        return (
          <section key={sub.id}>
            <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-[15px] font-semibold tracking-tight">{appName}</h2>
              {u && (
                <span className="text-xs text-muted-foreground">
                  Đang dùng {formatNumber(u.users_count)} người dùng · {formatMb(u.storage_mb)} · {formatNumber(u.records_count)} bản ghi
                  <span className="ml-1 opacity-70">(cập nhật {formatDateTime(u.captured_at)})</span>
                </span>
              )}
            </div>
            {/* Pricing cards — SaaS desktop */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {appPlans.map((p) => {
                const isCurrent = p.id === sub.plan_id;
                const isUpgrade = p.price_month > sub.price_month;
                return (
                  <div
                    key={p.id}
                    className={cn(
                      "relative flex flex-col rounded-xl border bg-card p-5 transition",
                      isCurrent ? "border-primary shadow-md ring-1 ring-primary/25" : "hover:border-primary/40 hover:shadow-sm",
                    )}
                  >
                    {isCurrent && (
                      <span className="absolute -top-2.5 left-4 inline-flex items-center gap-1 rounded-full bg-primary px-2.5 py-0.5 text-[10.5px] font-bold text-primary-foreground">
                        <Check className="h-3 w-3" strokeWidth={3} aria-hidden /> ĐANG DÙNG
                      </span>
                    )}
                    <div className="text-[14px] font-semibold">{p.name}</div>
                    <div className="mt-2 flex items-baseline gap-1">
                      <span className="text-[26px] font-bold tabular-nums leading-none tracking-tight">{formatMoney(p.price_month)}</span>
                      <span className="text-xs text-muted-foreground">/tháng</span>
                    </div>
                    <ul className="mt-3 space-y-1.5 text-[12.5px] text-muted-foreground">
                      <li className="flex items-center gap-1.5"><Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden /> Trả năm tặng 2 tháng</li>
                      {p.trial_days > 0 && (
                        <li className="flex items-center gap-1.5"><Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden /> Dùng thử {p.trial_days} ngày</li>
                      )}
                      <li className="flex items-center gap-1.5"><Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden /> Hỗ trợ trong giờ hành chính</li>
                    </ul>
                    <div className="mt-4 flex-1" />
                    {isCurrent ? (
                      <Button variant="outline" size="sm" disabled className="w-full">Gói hiện tại</Button>
                    ) : (
                      <Button
                        size="sm"
                        variant={isUpgrade ? "default" : "outline"}
                        className="w-full"
                        onClick={() => { setNote(""); setRequest({ subscriptionId: sub.id, fromName: sub.plan_name, plan: p }); }}
                      >
                        {isUpgrade && <ArrowUpRight className="mr-1 h-3.5 w-3.5" aria-hidden />}
                        {isUpgrade ? "Nâng cấp" : "Đổi gói"}
                      </Button>
                    )}
                  </div>
                );
              })}
              {appPlans.length === 0 && (
                <p className="rounded-xl border border-dashed bg-card px-4 py-6 text-center text-[13px] text-muted-foreground sm:col-span-2 lg:col-span-3">
                  App này chưa có gói khác để đổi.
                </p>
              )}
            </div>
          </section>
        );
      })}

      <Dialog open={request !== null} onOpenChange={(v) => !v && !mut.isPending && setRequest(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Yêu cầu đổi gói</DialogTitle>
            <DialogDescription>
              {request ? `${request.fromName} → ${request.plan.name} (${formatMoney(request.plan.price_month)}/tháng). ` : ""}
              Yêu cầu được gửi tới đội Kairo — chúng tôi xác nhận chi phí chênh lệch (nếu có) trước khi áp dụng.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="pc-note">Ghi chú thêm</Label>
            <Textarea id="pc-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="VD: cần thêm người dùng từ tháng sau…" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRequest(null)} disabled={mut.isPending}>Hủy</Button>
            <Button disabled={mut.isPending} onClick={() => mut.mutate()}>
              {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
              Gửi yêu cầu
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
