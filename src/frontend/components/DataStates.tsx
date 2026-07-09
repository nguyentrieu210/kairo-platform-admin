import type { ReactNode } from "react";
import { AlertTriangle, FilterX, Inbox, Lock, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** Skeleton dạng bảng: N dòng × N cột — khớp bố cục sắp hiện (RULES: skeleton thay spinner). */
export function TableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <TableBody>
      {Array.from({ length: rows }).map((_, r) => (
        <TableRow key={r}>
          {Array.from({ length: cols }).map((__, c) => (
            <TableCell key={c}>
              <Skeleton className="h-4 w-full max-w-[160px]" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </TableBody>
  );
}

/** Skeleton dạng danh sách card (Portal mobile). */
export function CardListSkeleton({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div className={cn("space-y-3", className)}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-app border bg-card p-4">
          <Skeleton className="mb-2 h-4 w-2/5" />
          <Skeleton className="mb-2 h-3 w-3/5" />
          <Skeleton className="h-3 w-1/4" />
        </div>
      ))}
    </div>
  );
}

/** Skeleton hàng thẻ KPI dashboard. */
export function StatCardsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-app border bg-card p-4">
          <Skeleton className="mb-3 h-3 w-24" />
          <Skeleton className="h-7 w-32" />
        </div>
      ))}
    </div>
  );
}

type EmptyKind = "empty" | "filtered" | "error" | "forbidden";

const EMPTY_META: Record<EmptyKind, { icon: typeof Inbox; title: string }> = {
  empty: { icon: Inbox, title: "Chưa có dữ liệu" },
  filtered: { icon: FilterX, title: "Không có kết quả khớp bộ lọc" },
  error: { icon: AlertTriangle, title: "Lỗi tải dữ liệu" },
  forbidden: { icon: Lock, title: "Bạn không có quyền xem mục này" },
};

/**
 * Empty state 3+ trạng thái (RULES): chưa-có (kèm CTA tạo mới) / lọc-không-ra (kèm Xóa bộ lọc)
 * / lỗi (kèm Tải lại) / không quyền.
 */
export function EmptyState({
  kind = "empty",
  title,
  description,
  action,
  onRetry,
  onClearFilter,
  className,
}: {
  kind?: EmptyKind;
  title?: string;
  description?: string;
  action?: ReactNode;
  onRetry?: () => void;
  onClearFilter?: () => void;
  className?: string;
}) {
  const meta = EMPTY_META[kind];
  const Icon = meta.icon;
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 rounded-app border border-dashed bg-card px-6 py-12 text-center", className)}>
      <Icon className="h-8 w-8 text-muted-foreground/60" aria-hidden />
      <div className="text-sm font-semibold">{title ?? meta.title}</div>
      {description && <div className="max-w-md text-[13px] text-muted-foreground">{description}</div>}
      {kind === "filtered" && onClearFilter && (
        <Button variant="outline" size="sm" className="mt-2" onClick={onClearFilter}>
          <FilterX className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Xóa bộ lọc
        </Button>
      )}
      {kind === "error" && onRetry && (
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Tải lại
        </Button>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Empty state nằm TRONG bảng (chiếm hết cột). */
export function TableEmpty({
  cols,
  kind = "empty",
  title,
  description,
  action,
  onRetry,
  onClearFilter,
}: {
  cols: number;
  kind?: EmptyKind;
  title?: string;
  description?: string;
  action?: ReactNode;
  onRetry?: () => void;
  onClearFilter?: () => void;
}) {
  return (
    <TableBody>
      <TableRow className="hover:bg-transparent">
        <TableCell colSpan={cols} className="p-0">
          <EmptyState
            kind={kind}
            title={title}
            description={description}
            action={action}
            onRetry={onRetry}
            onClearFilter={onClearFilter}
            className="rounded-none border-0 bg-transparent"
          />
        </TableCell>
      </TableRow>
    </TableBody>
  );
}
