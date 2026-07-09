import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type SearchOption = { value: string; label: string; hint?: string };

/**
 * Combobox tìm kiếm server-side (kiểu Link field ERPNext): gõ để lọc, chọn 1 bản ghi.
 * fetcher(q) gọi API thật — không hardcode dữ liệu.
 */
export function SearchSelect({
  value,
  valueLabel,
  onSelect,
  fetcher,
  queryKey,
  placeholder = "Chọn…",
  searchPlaceholder = "Gõ để tìm…",
  emptyText = "Không tìm thấy kết quả.",
  disabled,
  className,
}: {
  value: string | null;
  /** Nhãn hiển thị của giá trị đang chọn (đưa từ ngoài vào vì option có thể chưa nạp). */
  valueLabel?: string | null;
  onSelect: (option: SearchOption | null) => void;
  fetcher: (q: string) => Promise<SearchOption[]>;
  queryKey: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const query = useQuery({
    queryKey: ["search-select", queryKey, search],
    queryFn: () => fetcher(search),
    enabled: open,
    staleTime: 15_000,
  });
  const options = query.data ?? [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn("w-full justify-between font-normal", !value && "text-muted-foreground", className)}
        >
          <span className="truncate">{value ? valueLabel ?? value : placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder={searchPlaceholder} value={search} onValueChange={setSearch} />
          <CommandList>
            {query.isFetching && (
              <div className="flex items-center justify-center gap-2 py-4 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Đang tìm…
              </div>
            )}
            {!query.isFetching && query.isError && (
              <div className="py-4 text-center text-sm text-danger">Lỗi tải dữ liệu — thử lại.</div>
            )}
            {!query.isFetching && !query.isError && options.length === 0 && <CommandEmpty>{emptyText}</CommandEmpty>}
            {!query.isFetching && options.length > 0 && (
              <CommandGroup>
                {options.map((opt) => (
                  <CommandItem
                    key={opt.value}
                    value={opt.value}
                    onSelect={() => {
                      onSelect(opt.value === value ? null : opt);
                      setOpen(false);
                    }}
                  >
                    <Check className={cn("mr-2 h-4 w-4", value === opt.value ? "opacity-100" : "opacity-0")} aria-hidden />
                    <span className="flex-1 truncate">{opt.label}</span>
                    {opt.hint && <span className="ml-2 shrink-0 text-xs text-muted-foreground">{opt.hint}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
