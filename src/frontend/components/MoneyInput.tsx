import { forwardRef } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const nf = new Intl.NumberFormat("vi-VN");

/**
 * Ô nhập tiền VND: hiện phân cách nghìn NGAY KHI GÕ (RULES), giá trị thật là số nguyên.
 * value=null → ô trống.
 */
export const MoneyInput = forwardRef<
  HTMLInputElement,
  Omit<React.ComponentProps<typeof Input>, "value" | "onChange" | "type"> & {
    value: number | null;
    onChange: (value: number | null) => void;
  }
>(function MoneyInput({ value, onChange, className, ...props }, ref) {
  return (
    <div className="relative">
      <Input
        ref={ref}
        type="text"
        inputMode="numeric"
        value={value === null ? "" : nf.format(value)}
        onChange={(e) => {
          const digits = e.target.value.replace(/[^\d]/g, "");
          if (!digits) return onChange(null);
          const n = Number(digits);
          onChange(Number.isSafeInteger(n) ? n : value);
        }}
        className={cn("pr-8 text-right tabular-nums", className)}
        {...props}
      />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">₫</span>
    </div>
  );
});
