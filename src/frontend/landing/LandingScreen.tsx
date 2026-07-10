import { useState, type FormEvent } from "react";
import {
  Calculator, Warehouse, Factory, Dumbbell, Sparkles, Home, QrCode, Stethoscope, CupSoda,
  ArrowRight, CheckCircle2, ShieldCheck, Zap, Smartphone, LineChart, Loader2, Phone,
} from "lucide-react";

/**
 * Landing bán hàng công khai của hệ sinh thái — đăng ký THẬT (POST /api/public/signup).
 * Không số liệu bịa: app kê dưới đây là app ĐANG CHẠY THẬT; số liệu ngành có ghi nguồn.
 * Trang public đứng độc lập (fetch trần, không dùng session admin/portal).
 */

const APPS = [
  { key: "ketoan", icon: Calculator, name: "Kế toán", desc: "Chuẩn TT99/2025, UX kiểu MISA, kế toán kép, BCTC B01/B02", live: true, color: "bg-blue-600" },
  { key: "kho", icon: Warehouse, name: "Quản lý kho", desc: "Nhập–Xuất–Tồn đa kho, giá vốn bình quân, phiếu 01/02-VT", live: true, color: "bg-emerald-600" },
  { key: "san-xuat-nhua", icon: Factory, name: "Sản xuất nhựa", desc: "Lệnh SX, ca máy, khuôn đếm shot, phế/tái sinh, giá thành", live: false, color: "bg-slate-700" },
  { key: "gym", icon: Dumbbell, name: "Phòng gym", desc: "Hội viên, gói tập, booking PT, hoa hồng", live: true, color: "bg-orange-600" },
  { key: "spa", icon: Sparkles, name: "Spa tại nhà", desc: "Đặt lịch on-demand, điều phối KTV, combo thẻ tiền", live: true, color: "bg-pink-600" },
  { key: "nha-tro", icon: Home, name: "Nhà trọ", desc: "Phòng, điện nước, hóa đơn tự động, cổng khách thuê", live: true, color: "bg-teal-600" },
  { key: "diem-danh", icon: QrCode, name: "Điểm danh QR", desc: "Chuỗi trung tâm thể thao, check-in QR, chuyên cần", live: true, color: "bg-violet-600" },
  { key: "phong-kham", icon: Stethoscope, name: "Phòng khám", desc: "Giao việc, quy trình dịch vụ thẩm mỹ", live: true, color: "bg-cyan-600" },
  { key: "fnb", icon: CupSoda, name: "Cà phê / trà sữa", desc: "POS, menu, nguyên liệu trừ theo công thức", live: true, color: "bg-amber-600" },
] as const;

const PAINS = [
  { stat: "78%", text: "doanh nghiệp sản xuất không biết chính xác giá thành từng sản phẩm", src: "Khảo sát ngành của ITG Technology" },
  { stat: "35%", text: "phát sinh chi phí vì không kiểm soát được nguyên vật liệu đầu vào", src: "ITG Technology" },
  { stat: "30%", text: "chậm tiến độ giao hàng do kế hoạch vỡ khi đơn đổi liên tục", src: "ITG Technology" },
] as const;

type Plan = { name: string; price: string; per: string; hot?: boolean; features: string[] };
const PLANS: Plan[] = [
  { name: "Cơ bản", price: "149.000", per: "đ/app/tháng", features: ["1 app nghiệp vụ", "3 người dùng", "Dữ liệu riêng biệt 100%", "Sao lưu hằng ngày", "Hỗ trợ qua Zalo"] },
  { name: "Chuyên nghiệp", price: "299.000", per: "đ/app/tháng", hot: true, features: ["1 app nghiệp vụ", "10 người dùng", "Báo cáo nâng cao + xuất Excel", "Trợ lý AI hỏi đáp số liệu", "Hỗ trợ ưu tiên"] },
  { name: "Toàn diện", price: "499.000", per: "đ/app/tháng", features: ["1 app nghiệp vụ", "Không giới hạn người dùng", "Toàn bộ tính năng Pro", "Tùy biến theo yêu cầu", "Kỹ thuật viên riêng"] },
];

type FormState = { name: string; phone: string; email: string; company: string; interest_app: string; note: string; website: string };
const EMPTY: FormState = { name: "", phone: "", email: "", company: "", interest_app: "", note: "", website: "" };

export default function LandingScreen() {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const set = (k: keyof FormState) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (form.name.trim().length < 2) return setErr("Vui lòng nhập họ tên.");
    if (!/^(0|\+84)\d{8,10}$/.test(form.phone.trim())) return setErr("Số điện thoại chưa đúng (VD: 0912345678).");
    setSending(true);
    try {
      const res = await fetch("/api/public/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, email: form.email.trim() }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: { message?: string } } | null;
      if (!res.ok || !json?.ok) throw new Error(json?.error?.message ?? "Gửi đăng ký thất bại, vui lòng thử lại.");
      setDone(true);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Gửi đăng ký thất bại, vui lòng thử lại.");
    } finally {
      setSending(false);
    }
  }

  const scrollToForm = () => document.getElementById("dang-ky")?.scrollIntoView({ behavior: "smooth" });

  return (
    <div className="min-h-dvh scroll-smooth bg-slate-950 text-slate-100">
      {/* ===== Nav ===== */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-slate-950/80 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 text-sm font-black text-white">T</span>
            <span className="text-lg font-bold tracking-tight">Toka<span className="text-sky-400"> Suite</span></span>
          </div>
          <nav className="hidden items-center gap-6 text-sm text-slate-300 md:flex">
            <a href="#phan-he" className="hover:text-white">Phân hệ</a>
            <a href="#vi-sao" className="hover:text-white">Vì sao Toka</a>
            <a href="#bang-gia" className="hover:text-white">Bảng giá</a>
          </nav>
          <button onClick={scrollToForm} className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-400">
            Dùng thử miễn phí
          </button>
        </div>
      </header>

      {/* ===== Hero ===== */}
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -top-40 left-1/2 h-[480px] w-[720px] -translate-x-1/2 rounded-full bg-sky-600/20 blur-3xl" />
          <div className="absolute bottom-0 right-0 h-72 w-72 rounded-full bg-indigo-600/20 blur-3xl" />
        </div>
        <div className="relative mx-auto max-w-6xl px-4 pb-20 pt-16 text-center md:pt-24">
          <p className="mx-auto mb-4 w-fit rounded-full border border-sky-500/30 bg-sky-500/10 px-4 py-1.5 text-xs font-medium text-sky-300">
            Hệ sinh thái phần mềm quản trị cho doanh nghiệp Việt
          </p>
          <h1 className="mx-auto max-w-3xl text-4xl font-extrabold leading-tight tracking-tight md:text-6xl">
            Vận hành cả doanh nghiệp trên <span className="bg-gradient-to-r from-sky-400 to-indigo-400 bg-clip-text text-transparent">một nền tảng</span>
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-base text-slate-300 md:text-lg">
            Kế toán chuẩn TT99 · Kho · Sản xuất · Bán hàng — mỗi phân hệ là một app tinh gọn,
            dữ liệu của bạn tách riêng 100%, dùng ngay trong ngày, không cần dự án triển khai vài tháng.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <button onClick={scrollToForm} className="inline-flex h-12 items-center gap-2 rounded-xl bg-sky-500 px-7 text-base font-semibold text-white shadow-lg shadow-sky-500/25 transition hover:bg-sky-400">
              Đăng ký dùng thử 14 ngày <ArrowRight className="size-4" />
            </button>
            <a href="#phan-he" className="inline-flex h-12 items-center rounded-xl border border-white/15 px-7 text-base font-medium text-slate-200 transition hover:bg-white/5">
              Xem các phân hệ
            </a>
          </div>
          <p className="mt-4 text-xs text-slate-400">Không cần thẻ · Cài đặt trong 24h · Hủy bất cứ lúc nào</p>
        </div>
      </section>

      {/* ===== Lưới phân hệ (kiểu launcher) ===== */}
      <section id="phan-he" className="mx-auto max-w-6xl px-4 py-16">
        <h2 className="text-center text-2xl font-bold md:text-3xl">Một nền tảng — đủ phân hệ cho từng nghề</h2>
        <p className="mx-auto mt-2 max-w-xl text-center text-sm text-slate-400">
          Chọn đúng app cho nghiệp vụ của bạn. Thuê từng app, thêm app thứ hai được giảm 20%.
        </p>
        <div className="mt-10 grid grid-cols-2 gap-4 sm:grid-cols-3">
          {APPS.map((a) => (
            <button
              key={a.key}
              onClick={() => { set("interest_app")(a.key); scrollToForm(); }}
              className="group relative flex flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-6 text-center transition hover:border-sky-500/40 hover:bg-white/[0.06]"
            >
              {!a.live && (
                <span className="absolute right-3 top-3 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">Sắp ra mắt</span>
              )}
              <span className={`grid size-14 place-items-center rounded-2xl ${a.color} text-white shadow-lg transition group-hover:scale-105`}>
                <a.icon className="size-7" />
              </span>
              <span className="text-sm font-semibold">{a.name}</span>
              <span className="text-xs leading-relaxed text-slate-400">{a.desc}</span>
            </button>
          ))}
        </div>
      </section>

      {/* ===== Nỗi đau có nguồn ===== */}
      <section id="vi-sao" className="border-y border-white/10 bg-white/[0.02]">
        <div className="mx-auto max-w-6xl px-4 py-16">
          <h2 className="text-center text-2xl font-bold md:text-3xl">Excel đang âm thầm lấy tiền của bạn</h2>
          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {PAINS.map((p) => (
              <div key={p.stat} className="rounded-2xl border border-white/10 bg-slate-900/60 p-6">
                <div className="text-4xl font-extrabold text-sky-400">{p.stat}</div>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">{p.text}</p>
                <p className="mt-3 text-[11px] text-slate-500">Nguồn: {p.src}</p>
              </div>
            ))}
          </div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: Zap, t: "Dùng ngay trong ngày", d: "Không dự án triển khai dài — đăng ký hôm nay, nhập liệu ngày mai." },
              { icon: Smartphone, t: "Mobile cho người làm", d: "Thợ đứng máy, thủ kho, lễ tân thao tác trên điện thoại, không cần máy tính." },
              { icon: ShieldCheck, t: "Dữ liệu tách riêng 100%", d: "Mỗi khách một hệ thống + cơ sở dữ liệu riêng — không dùng chung với ai." },
              { icon: LineChart, t: "Số liệu ra quyết định", d: "Dashboard mỗi sáng: cái gì đang chạy, cái gì sắp trễ, tiền đang ở đâu." },
            ].map((f) => (
              <div key={f.t} className="flex gap-3">
                <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-sky-500/15 text-sky-400"><f.icon className="size-4.5" /></span>
                <div>
                  <p className="text-sm font-semibold">{f.t}</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">{f.d}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ===== Bảng giá ===== */}
      <section id="bang-gia" className="mx-auto max-w-6xl px-4 py-16">
        <h2 className="text-center text-2xl font-bold md:text-3xl">Bảng giá đơn giản, không phí ẩn</h2>
        <p className="mx-auto mt-2 max-w-xl text-center text-sm text-slate-400">
          Thanh toán theo năm tặng 2 tháng. Thuê từ app thứ hai giảm 20%. Dùng thử 14 ngày miễn phí.
        </p>
        <div className="mt-10 grid gap-6 md:grid-cols-3">
          {PLANS.map((p) => (
            <div key={p.name} className={`relative rounded-2xl border p-7 ${p.hot ? "border-sky-500/60 bg-sky-500/[0.07] shadow-xl shadow-sky-500/10" : "border-white/10 bg-white/[0.03]"}`}>
              {p.hot && <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-sky-500 px-3 py-1 text-[11px] font-bold text-white">PHỔ BIẾN NHẤT</span>}
              <p className="text-sm font-semibold text-slate-300">{p.name}</p>
              <p className="mt-3"><span className="text-3xl font-extrabold">{p.price}</span> <span className="text-xs text-slate-400">{p.per}</span></p>
              <ul className="mt-5 space-y-2.5">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2 text-sm text-slate-300">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-sky-400" /> {f}
                  </li>
                ))}
              </ul>
              <button onClick={scrollToForm} className={`mt-6 w-full rounded-lg py-2.5 text-sm font-semibold transition ${p.hot ? "bg-sky-500 text-white hover:bg-sky-400" : "border border-white/15 text-slate-200 hover:bg-white/5"}`}>
                Chọn gói này
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* ===== Form đăng ký THẬT ===== */}
      <section id="dang-ky" className="border-t border-white/10 bg-gradient-to-b from-slate-950 to-slate-900">
        <div className="mx-auto max-w-2xl px-4 py-16">
          <h2 className="text-center text-2xl font-bold md:text-3xl">Đăng ký dùng thử miễn phí</h2>
          <p className="mt-2 text-center text-sm text-slate-400">Để lại thông tin — chúng tôi gọi lại trong 24 giờ làm việc và dựng hệ thống riêng cho bạn.</p>

          {done ? (
            <div className="mt-10 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-8 text-center">
              <CheckCircle2 className="mx-auto size-12 text-emerald-400" />
              <p className="mt-4 text-lg font-semibold text-emerald-300">Đã nhận đăng ký của bạn!</p>
              <p className="mt-2 text-sm text-slate-300">Đội ngũ Toka sẽ liên hệ qua số điện thoại bạn để lại trong vòng 24 giờ làm việc để tư vấn và bàn giao hệ thống dùng thử.</p>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-10 space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-6 md:p-8">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Họ tên *" value={form.name} onChange={set("name")} placeholder="Nguyễn Văn A" />
                <Field label="Số điện thoại *" value={form.phone} onChange={set("phone")} placeholder="0912345678" inputMode="tel" />
                <Field label="Email" value={form.email} onChange={set("email")} placeholder="ban@congty.vn" inputMode="email" />
                <Field label="Tên công ty / cơ sở" value={form.company} onChange={set("company")} placeholder="Công ty TNHH ..." />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Bạn quan tâm phân hệ nào?</label>
                <select
                  value={form.interest_app}
                  onChange={(e) => set("interest_app")(e.target.value)}
                  className="h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-3 text-sm text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="">— Chưa rõ, cần tư vấn —</option>
                  {APPS.map((a) => <option key={a.key} value={a.key}>{a.name}{a.live ? "" : " (sắp ra mắt)"}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Ghi chú (nghiệp vụ, số người dùng, câu hỏi...)</label>
                <textarea
                  value={form.note}
                  onChange={(e) => set("note")(e.target.value)}
                  rows={3}
                  className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500"
                  placeholder="VD: xưởng ép nhựa 12 máy, cần theo dõi ca máy và phế..."
                />
              </div>
              {/* Honeypot — ẩn với người thật */}
              <input type="text" value={form.website} onChange={(e) => set("website")(e.target.value)} className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" />
              {err && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">{err}</p>}
              <button type="submit" disabled={sending} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-500 text-base font-semibold text-white transition hover:bg-sky-400 disabled:opacity-60">
                {sending ? <><Loader2 className="size-4 animate-spin" /> Đang gửi…</> : <>Đăng ký ngay <ArrowRight className="size-4" /></>}
              </button>
              <p className="text-center text-[11px] text-slate-500">Gửi đăng ký nghĩa là bạn đồng ý để Toka liên hệ tư vấn. Thông tin của bạn không chia sẻ cho bên thứ ba.</p>
            </form>
          )}
        </div>
      </section>

      {/* ===== Footer ===== */}
      <footer className="border-t border-white/10 py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-sm text-slate-400 md:flex-row">
          <div className="flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-lg bg-gradient-to-br from-sky-500 to-indigo-600 text-xs font-black text-white">T</span>
            <span className="font-semibold text-slate-200">Toka Suite</span>
            <span>· Hệ sinh thái phần mềm quản trị doanh nghiệp Việt</span>
          </div>
          <a href="mailto:tokatech2026@gmail.com" className="inline-flex items-center gap-1.5 hover:text-white"><Phone className="size-3.5" /> tokatech2026@gmail.com</a>
        </div>
      </footer>
    </div>
  );
}

function Field(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; inputMode?: "tel" | "email" }) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-medium text-slate-300">{props.label}</label>
      <input
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        inputMode={props.inputMode}
        className="h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-3 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-sky-500"
      />
    </div>
  );
}
