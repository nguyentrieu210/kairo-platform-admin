import { useNavigate } from "react-router-dom";
import { PlusCircle, ShoppingCart } from "lucide-react";
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command";
import { ADMIN_NAV } from "./AdminShell";

/** Ctrl+K — nhảy trang + hành động nhanh (RULES "Điều hướng bắt buộc"). */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const navigate = useNavigate();

  function go(to: string) {
    onOpenChange(false);
    navigate(to);
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Tìm màn hình hoặc gõ lệnh…" />
      <CommandList>
        <CommandEmpty>Không tìm thấy lệnh phù hợp.</CommandEmpty>
        <CommandGroup heading="Hành động nhanh">
          <CommandItem onSelect={() => go("/khach-hang?new=1")}>
            <PlusCircle className="mr-2 h-4 w-4" aria-hidden /> Tạo khách hàng mới
          </CommandItem>
          <CommandItem onSelect={() => go("/thue-bao?new=1")}>
            <ShoppingCart className="mr-2 h-4 w-4" aria-hidden /> Bán mới (tạo thuê bao)
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Màn hình">
          {ADMIN_NAV.map((it) => {
            const Icon = it.icon;
            return (
              <CommandItem key={it.to} onSelect={() => go(it.to)}>
                <Icon className="mr-2 h-4 w-4" aria-hidden /> {it.label}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
