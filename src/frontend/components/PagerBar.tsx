import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatNumber } from "@/lib/format";

/** Thanh phân trang server-side: «Trang X/Y · N bản ghi» + Prev/Next. */
export function PagerBar({
  page,
  limit,
  total,
  onPage,
  className,
}: {
  page: number;
  limit: number;
  total: number;
  onPage: (page: number) => void;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (total <= 0) return null;
  return (
    <div className={"flex items-center justify-between gap-3 px-1 py-2 text-[13px] text-muted-foreground " + (className ?? "")}>
      <div>
        Trang <span className="font-medium text-foreground">{page}</span>/{pages} · {formatNumber(total)} bản ghi
      </div>
      <div className="flex items-center gap-1.5">
        <Button variant="outline" size="sm" className="h-7 px-2" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Trang trước">
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </Button>
        <Button variant="outline" size="sm" className="h-7 px-2" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Trang sau">
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
      </div>
    </div>
  );
}
