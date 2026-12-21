import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/cloud/auth';
import { listWebsiteCollections } from '@/cloud/data';

/**
 * 「移动到 / 复制到」的目标集合选项。
 *
 * 与集合看板共用 `['website-collections']` 缓存键：看板新增/改名后，链接表格里的
 * 目标列表自动同步，不需要各自维护一份。
 */
export interface WebsiteCollectionOption {
  id: number;
  name: string;
}

export function useWebsiteCollectionOptions(): WebsiteCollectionOption[] {
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const query = useQuery({
    queryKey: ['website-collections'],
    queryFn: listWebsiteCollections,
    enabled: uid !== null,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  return useMemo(
    () => (query.data ?? []).map((item) => ({ id: item.id, name: item.name })),
    [query.data],
  );
}
