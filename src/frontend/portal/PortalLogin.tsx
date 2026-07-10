import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { api, ApiError, setSessionToken } from "@/lib/apiClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type LoginResp = {
  token: string;
  user: { id: string; email: string; name: string; is_owner: number; must_change_password: number };
  tenant: { code: string; name: string; status: string };
};

/** Login Customer Portal — mobile-first; email trùng nhiều tenant thì hỏi thêm mã khách hàng. */
export default function PortalLogin({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [tenantCode, setTenantCode] = useState("");
  const [needTenantCode, setNeedTenantCode] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const login = useMutation({
    mutationFn: () =>
      api.post<LoginResp>("/portal/auth/login", {
        email,
        password,
        ...(tenantCode.trim() ? { tenant_code: tenantCode.trim().toLowerCase() } : {}),
      }),
    onSuccess: (data) => {
      setSessionToken("portal", data.token);
      toast.success(`Chào ${data.user.name} — ${data.tenant.name}!`);
      if (data.user.must_change_password === 1) {
        toast.info("Bạn đang dùng mật khẩu tạm — hãy đổi mật khẩu trong mục Công ty.");
      }
      onLoggedIn();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "PORTAL_TENANT_AMBIGUOUS") {
        setNeedTenantCode(true);
        setError("Email này thuộc nhiều công ty — nhập thêm mã khách hàng để chọn.");
        return;
      }
      setError(e instanceof ApiError ? e.message : "Đăng nhập thất bại, thử lại.");
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setError(null);
    login.mutate();
  }

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-background p-4">
      {/* Nền brand Kairo — đồng bộ landing kairo.vn (#1B4DFF + sky trên nền sáng). */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-gradient-to-br from-[#1B4DFF]/[0.07] via-transparent to-sky-400/10" />
        <div className="absolute -top-32 left-1/2 h-96 w-[560px] -translate-x-1/2 rounded-full bg-[#1B4DFF]/15 blur-3xl" />
        <div className="absolute -bottom-40 -right-24 h-80 w-80 rounded-full bg-sky-400/15 blur-3xl" />
      </div>

      <div className="relative w-full max-w-sm">
        <div className="mb-5 flex items-center justify-center gap-2.5">
          <span className="grid size-11 place-items-center rounded-xl bg-gradient-to-br from-[#1B4DFF] to-sky-500 text-lg font-black text-white shadow-lg shadow-blue-500/25">K</span>
          <span className="text-2xl font-bold tracking-tight">Kairo<span className="text-[#1B4DFF]"> ID</span></span>
        </div>

      <Card className="relative w-full rounded-2xl border-slate-200/80 shadow-xl shadow-blue-500/[0.07]">
        <CardHeader className="items-center pb-4 text-center">
          <CardTitle className="text-[17px]">Cổng ứng dụng doanh nghiệp</CardTitle>
          <CardDescription>Một đăng nhập — mở mọi phần mềm công ty bạn đang dùng</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pt-email">Email</Label>
              <Input
                id="pt-email"
                type="email"
                autoComplete="username"
                placeholder="ban@congty.vn"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoFocus
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pt-password">Mật khẩu</Label>
              <div className="relative">
                <Input
                  id="pt-password"
                  type={showPw ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pr-10"
                  required
                />
                <button
                  type="button"
                  aria-label={showPw ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPw((v) => !v)}
                >
                  {showPw ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                </button>
              </div>
            </div>
            {needTenantCode && (
              <div className="space-y-1.5">
                <Label htmlFor="pt-tenant">Mã khách hàng</Label>
                <Input
                  id="pt-tenant"
                  value={tenantCode}
                  onChange={(e) => setTenantCode(e.target.value)}
                  placeholder="vd: bao-luan"
                  className="font-mono text-[13px]"
                  autoFocus
                />
              </div>
            )}

            {error && <div className="rounded-md bg-danger/10 px-3 py-2 text-[13px] text-danger">{error}</div>}

            <Button type="submit" className="w-full" disabled={login.isPending || !email.trim() || !password}>
              {login.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              Đăng nhập
            </Button>

            <div className="text-center text-xs text-muted-foreground">
              <button
                type="button"
                className="hover:text-foreground hover:underline"
                onClick={() => toast.info("Liên hệ hỗ trợ Kairo để được đặt lại mật khẩu (hotline/Zalo trong hợp đồng).")}
              >
                Quên mật khẩu?
              </button>
            </div>
          </form>
        </CardContent>
      </Card>

        <p className="mt-4 text-center text-[11px] text-muted-foreground">
          Một sản phẩm của <a href="https://kairo.vn" target="_blank" rel="noreferrer" className="font-medium text-[#1B4DFF] hover:underline">Kairo Platform</a>
        </p>
      </div>
    </div>
  );
}
