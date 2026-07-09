import { useEffect, useState } from "react";

/** Trả về giá trị sau khi ngừng gõ `ms` — dùng cho ô tìm kiếm gọi API. */
export function useDebounced<T>(value: T, ms = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}
