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
      toast.success("Đã gửi yêu cầu đổi gói — đội AppWeb sẽ liên hệ xác nhận.");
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
    <div className="space-y-4">
      <h1 className="text-base font-semibold tracking-tight">Gói dịch vụ</h1>

      {subscriptions.length === 0 && (
        <EmptyState kind="empty" title="Chưa có thuê bao" description="Liên hệ AppWeb để được tư vấn gói phù hợp." />
      )}

      {subscriptions.map((sub) => {
        const appPlans = plans.filter((p) => p.app_key === sub.app_key).sort((a, b) => a.sort - b.sort);
        const u = usage.find((x) => x.app_key === sub.app_key);
        return (
          <section key={sub.id} className="space-y-2">
            <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">{sub.app_key}</h2>
            {u && (
              <p className="text-[12px] text-muted-foreground">
                Đang dùng: {formatNumber(u.users_count)} người dùng · {formatMb(u.storage_mb)} · {formatNumber(u.records_count)} bản ghi
                <span className="ml-1">(cập nhật {formatDateTime(u.captured_at)})</span>
              </p>
            )}
            <div className="space-y-2">
              {appPlans.map((p) => {
                const isCurrent = p.id === sub.plan_id;
                const isUpgrade = p.price_month > sub.price_month;
                return (
                  <div
                    key={p.id}
                    className={cn(
                      "flex items-center gap-3 rounded-app border bg-card p-3.5",
                      isCurrent && "border-primary/50 ring-1 ring-primary/20",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-semibold">{p.name}</span>
                        {isCurrent && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary">
                            <Check className="h-3 w-3" aria-hidden /> Đang dùng
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">{formatMoney(p.price_month)}/tháng · trả năm tặng 2 tháng</div>
                    </div>
                    {!isCurrent && (
                      <Button
                        size="sm"
                        variant={isUpgrade ? "default" : "outline"}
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
                <p className="rounded-app border border-dashed bg-card px-3.5 py-4 text-center text-[13px] text-muted-foreground">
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
              Yêu cầu được gửi tới đội AppWeb — chúng tôi xác nhận chi phí chênh lệch (nếu có) trước khi áp dụng.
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
