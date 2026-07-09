import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, EyeOff, Loader2, ShieldCheck } from "lucide-react";
import { api, ApiError, setSessionToken } from "@/lib/apiClient";
import type { AdminUser } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Login PlatformAdmin — card giữa màn hình, nền gradient nhẹ (RULES "Trang Login"). */
export default function LoginScreen({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const login = useMutation({
    mutationFn: () => api.post<{ token: string; user: AdminUser }>("/admin/auth/login", { email, password }),
    onSuccess: (data) => {
      setSessionToken("admin", data.token);
      toast.success(`Chào ${data.user.name}!`);
      onLoggedIn();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : "Đăng nhập thất bại, thử lại."),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setError(null);
    login.mutate();
  }

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-background p-4">
      {/* Nền gradient/hoạ tiết nhẹ — có biến thể dark (không chói). */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -left-32 -top-32 h-96 w-96 rounded-full bg-primary/15 blur-3xl dark:bg-primary/10" />
        <div className="absolute -bottom-40 -right-24 h-[28rem] w-[28rem] rounded-full bg-locked/15 blur-3xl dark:bg-locked/10" />
      </div>

      <Card className="relative w-full max-w-sm shadow-soft">
        <CardHeader className="items-center text-center">
          <div className="mb-2 grid h-12 w-12 place-items-center rounded-app bg-gradient-to-br from-locked to-primary text-primary-foreground shadow-soft">
            <ShieldCheck className="h-6 w-6" aria-hidden />
          </div>
          <CardTitle className="text-lg">AppWeb Platform</CardTitle>
          <CardDescription>Control plane — quản lý khách hàng, gói &amp; thanh toán</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="login-email">Email</Label>
              <Input
                id="login-email"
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
              <Label htmlFor="login-password">Mật khẩu</Label>
              <div className="relative">
                <Input
                  id="login-password"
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

            {error && <div className="rounded-md bg-danger/10 px-3 py-2 text-[13px] text-danger">{error}</div>}

            <Button type="submit" className="w-full" disabled={login.isPending || !email.trim() || !password}>
              {login.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              Đăng nhập
            </Button>

            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <button
                type="button"
                className="hover:text-foreground hover:underline"
                onClick={() => toast.info("Liên hệ quản trị viên để được đặt lại mật khẩu.")}
              >
                Quên mật khẩu?
              </button>
              <button
                type="button"
                className="hover:text-foreground hover:underline"
                onClick={() => toast.info("Tài khoản do quản trị viên cấp — liên hệ để được cấp tài khoản.")}
              >
                Chưa có tài khoản?
              </button>
            </div>
          </form>
          <div className="mt-4 border-t pt-3 text-center text-[11px] text-muted-foreground">
            <button type="button" className="hover:underline" onClick={() => toast.info("Điều khoản sử dụng: tài liệu đang được biên soạn.")}>Điều khoản sử dụng</button>
            <span className="mx-1.5">·</span>
            <button type="button" className="hover:underline" onClick={() => toast.info("Chính sách bảo mật: tài liệu đang được biên soạn.")}>Chính sách bảo mật</button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
