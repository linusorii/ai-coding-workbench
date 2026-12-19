import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getProject,
  getWebsiteCollection,
  listProjectGroups,
  listProjects,
  listPrompts,
  listWebsiteCollections,
  listWebsiteGroups,
  listWebsiteLinks,
} from './data';
import type { Project, Prompt, WebsiteCollection, WebsiteLink } from './types';
import { readCache, writeCache } from './cache';

/** 项目与提示词的读取口径集中在这里，页面只关心 loading / error / data。 */

export function useProjects(uid: string | null) {
  const cached = useMemo(() => (uid ? readCache<Project[]>(`projects:${uid}`) : null), [uid]);

  return useQuery({
    queryKey: ['projects', uid],
    queryFn: async () => {
      const rows = await listProjects();
      if (uid) writeCache(`projects:${uid}`, rows);
      return rows;
    },
    enabled: Boolean(uid),
    initialData: cached?.data,
    initialDataUpdatedAt: cached?.at,
    // 缓存只负责首帧：挂载即重新验证，拿到服务端结果后覆盖
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useProjectGroups(uid: string | null) {
  return useQuery({
    queryKey: ['project-groups', uid],
    queryFn: listProjectGroups,
    enabled: Boolean(uid),
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useProject(id: number | null, uid: string | null) {
  const cached = useMemo(() => (uid && id ? readCache<Project>(`project:${uid}:${id}`) : null), [uid, id]);

  return useQuery({
    queryKey: ['project', uid, id],
    queryFn: async () => {
      const project = await getProject(id as number);
      if (uid && id && project) writeCache(`project:${uid}:${id}`, project);
      return project;
    },
    enabled: uid !== null && id !== null && Number.isFinite(id),
    initialData: cached?.data,
    initialDataUpdatedAt: cached?.at,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function usePrompts(projectId: number | null, uid: string | null) {
  const cached = useMemo(
    () => (uid && projectId ? readCache<Prompt[]>(`prompts:${uid}:${projectId}`) : null),
    [uid, projectId],
  );

  return useQuery({
    queryKey: ['prompts', uid, projectId],
    queryFn: async () => {
      const rows = await listPrompts(projectId as number);
      if (uid && projectId) writeCache(`prompts:${uid}:${projectId}`, rows);
      return rows;
    },
    enabled: uid !== null && projectId !== null && Number.isFinite(projectId),
    initialData: cached?.data,
    initialDataUpdatedAt: cached?.at,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

/* ------------------------------------------------------------ 网站链接（资源） */

export function useWebsiteGroups(uid: string | null) {
  return useQuery({
    queryKey: ['website-groups', uid],
    queryFn: listWebsiteGroups,
    enabled: Boolean(uid),
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useWebsiteCollections(uid: string | null) {
  const cached = useMemo(
    () => (uid ? readCache<WebsiteCollection[]>(`website-collections:${uid}`) : null),
    [uid],
  );

  return useQuery({
    queryKey: ['website-collections', uid],
    queryFn: async () => {
      const rows = await listWebsiteCollections();
      if (uid) writeCache(`website-collections:${uid}`, rows);
      return rows;
    },
    enabled: Boolean(uid),
    initialData: cached?.data,
    initialDataUpdatedAt: cached?.at,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useWebsiteCollection(id: number | null, uid: string | null) {
  const cached = useMemo(
    () => (uid && id ? readCache<WebsiteCollection>(`website-collection:${uid}:${id}`) : null),
    [uid, id],
  );

  return useQuery({
    queryKey: ['website-collection', uid, id],
    queryFn: async () => {
      const collection = await getWebsiteCollection(id as number);
      if (uid && id && collection) writeCache(`website-collection:${uid}:${id}`, collection);
      return collection;
    },
    enabled: uid !== null && id !== null && Number.isFinite(id),
    initialData: cached?.data,
    initialDataUpdatedAt: cached?.at,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useWebsiteLinks(collectionId: number | null, uid: string | null) {
  const cached = useMemo(
    () => (uid && collectionId ? readCache<WebsiteLink[]>(`website-links:${uid}:${collectionId}`) : null),
    [uid, collectionId],
  );

  return useQuery({
    queryKey: ['website-links', uid, collectionId],
    queryFn: async () => {
      const rows = await listWebsiteLinks(collectionId as number);
      if (uid && collectionId) writeCache(`website-links:${uid}:${collectionId}`, rows);
      return rows;
    },
    enabled: uid !== null && collectionId !== null && Number.isFinite(collectionId),
    initialData: cached?.data,
    initialDataUpdatedAt: cached?.at,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}
