import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { statusMeta, type StatusMap } from "@/lib/labels";

/** Badge trạng thái màu nhất quán toàn app (map ở lib/labels.ts). */
export function StatusBadge({
  value,
  map,
  className,
}: {
  value: string | null | undefined;
  map: StatusMap;
  className?: string;
}) {
  const meta = statusMeta(map, value);
  return (
    <Badge variant="outline" className={cn("whitespace-nowrap font-medium", meta.className, className)}>
      {meta.label}
    </Badge>
  );
}
