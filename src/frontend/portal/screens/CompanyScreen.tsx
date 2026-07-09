import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Save } from "lucide-react";
import { api, setSessionToken } from "@/lib/apiClient";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PortalMe } from "../PortalApp";

type Company = {
  code: string;
  name: string;
  contact_email: string | null;
  contact_phone: string | null;
  tax_code: string | null;
  status: string;
};

/** Công ty: thông tin xuất hóa đơn/liên hệ + đổi mật khẩu tài khoản Portal. */
export default function CompanyScreen({ me }: { me: PortalMe }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["portal", "company"],
    queryFn: () => api.get<{ company: Company }>("/portal/company"),
  });

  if (query.isLoading) return <CardListSkeleton count={2} />;
  if (query.isError || !query.data) {
    return <EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} />;
  }

  return (
    <div className="space-y-4">
      <h1 className="text-base font-semibold tracking-tight">Công ty</h1>
      <CompanyForm company={query.data.company} onSaved={() => void queryClient.invalidateQueries({ queryKey: ["portal"] })} />
      <ChangePasswordCard email={me.user.email} />
    </div>
  );
}

function CompanyForm({ company, onSaved }: { company: Company; onSaved: () => void }) {
  const [name, setName] = useState(company.name);
  const [email, setEmail] = useState(company.contact_email ?? "");
  const [phone, setPhone] = useState(company.contact_phone ?? "");
  const [taxCode, setTaxCode] = useState(company.tax_code ?? "");

  useEffect(() => {
    setName(company.name);
    setEmail(company.contact_email ?? "");
    setPhone(company.contact_phone ?? "");
    setTaxCode(company.tax_code ?? "");
  }, [company]);

  const mut = useMutation({
    mutationFn: () =>
      api.patch("/portal/company", {
        name: name.trim() || undefined,
        contact_email: email.trim() || undefined,
        contact_phone: phone.trim() || undefined,
        tax_code: taxCode.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success("Đã lưu thông tin công ty.");
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });

  const dirty =
    name.trim() !== company.name ||
    email.trim() !== (company.contact_email ?? "") ||
    phone.trim() !== (company.contact_phone ?? "") ||
    taxCode.trim() !== (company.tax_code ?? "");

  return (
    <section className="space-y-3 rounded-app border bg-card p-4">
      <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Thông tin liên hệ &amp; xuất hóa đơn</h2>
      <div className="space-y-1.5">
        <Label htmlFor="co-name">Tên công ty</Label>
        <Input id="co-name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="co-email">Email nhận thông báo/hóa đơn</Label>
        <Input id="co-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="co-phone">Số điện thoại</Label>
          <Input id="co-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="co-tax">Mã số thuế</Label>
          <Input id="co-tax" value={taxCode} onChange={(e) => setTaxCode(e.target.value)} />
        </div>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[11.5px] text-muted-foreground">Mã khách hàng: <span className="font-mono">{company.code}</span></span>
        <Button size="sm" disabled={!dirty || !name.trim() || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Save className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
          Lưu
        </Button>
      </div>
    </section>
  );
}

/** Đổi mật khẩu Portal — server thu hồi mọi phiên sau khi đổi → tự về màn đăng nhập. */
function ChangePasswordCard({ email }: { email: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");

  const mut = useMutation({
    mutationFn: () => api.post("/portal/auth/change-password", { current_password: current, new_password: next }),
    onSuccess: () => {
      toast.success("Đã đổi mật khẩu — vui lòng đăng nhập lại bằng mật khẩu mới.");
      setCurrent("");
      setNext("");
      setConfirm("");
      // Mọi phiên đã bị thu hồi ở server — xóa token cục bộ, request kế tiếp sẽ đưa về login.
      setSessionToken("portal", null);
      window.location.assign("/portal");
    },
    onError: (e) => toast.error(e.message),
  });

  const valid = current.length > 0 && next.length >= 10 && next === confirm;

  return (
    <section className="space-y-3 rounded-app border bg-card p-4">
      <div>
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Đổi mật khẩu</h2>
        <p className="mt-0.5 text-[12px] text-muted-foreground">Tài khoản: {email}. Mật khẩu mới tối thiểu 10 ký tự; sau khi đổi phải đăng nhập lại.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="cp-current">Mật khẩu hiện tại</Label>
        <Input id="cp-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="cp-next">Mật khẩu mới</Label>
          <Input id="cp-next" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cp-confirm">Nhập lại mật khẩu mới</Label>
          <Input id="cp-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          {confirm.length > 0 && next !== confirm && <p className="text-xs text-danger">Chưa khớp.</p>}
        </div>
      </div>
      <div className="flex justify-end">
        <Button size="sm" disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
          Đổi mật khẩu
        </Button>
      </div>
    </section>
  );
}
