import { LOCAL_MODE } from '@/local-mode';
import * as localImpl from './data.local';
import * as cloudImpl from './data.cloud';

/**
 * 数据层门面（唯一出口）。
 *
 * 同一套函数签名有两个实现，按 `src/local-mode.ts` 的开关选用：
 *   · `LOCAL_MODE = true`  → `data.local.ts`  本机单机版（data/db.json + /api）
 *   · `LOCAL_MODE = false` → `data.cloud.ts`  云端多租户 SaaS 版（WorkBuddy 云服务 + RLS）
 *
 * 页面只 import 这里，所以切换模式不需要改任何页面代码。
 * 新增数据接口时务必**两个实现都补**，否则切换模式会编译失败——这正是刻意的：
 * 门面里用 `typeof localImpl.xxx` 卡住签名，漏一个就报错。
 */

const impl = LOCAL_MODE ? localImpl : cloudImpl;

export const arrangeNotebooks: typeof localImpl.arrangeNotebooks = impl.arrangeNotebooks;
export const arrangeProjectGroups: typeof localImpl.arrangeProjectGroups = impl.arrangeProjectGroups;
export const arrangeProjects: typeof localImpl.arrangeProjects = impl.arrangeProjects;
export const arrangeWebsiteCollections: typeof localImpl.arrangeWebsiteCollections = impl.arrangeWebsiteCollections;
export const arrangeWebsiteGroups: typeof localImpl.arrangeWebsiteGroups = impl.arrangeWebsiteGroups;
export const checkPlatformAdmin: typeof localImpl.checkPlatformAdmin = impl.checkPlatformAdmin;
export const createGlobalNotebook: typeof localImpl.createGlobalNotebook = impl.createGlobalNotebook;
export const createNotebook: typeof localImpl.createNotebook = impl.createNotebook;
export const createPlatformSharedNotebook: typeof localImpl.createPlatformSharedNotebook = impl.createPlatformSharedNotebook;
export const createPlatformSharedWebsiteLink: typeof localImpl.createPlatformSharedWebsiteLink = impl.createPlatformSharedWebsiteLink;
export const createCommonWebsiteLink: typeof localImpl.createCommonWebsiteLink = impl.createCommonWebsiteLink;
export const createProject: typeof localImpl.createProject = impl.createProject;
export const createProjectGroup: typeof localImpl.createProjectGroup = impl.createProjectGroup;
export const createPrompt: typeof localImpl.createPrompt = impl.createPrompt;
export const createWebsiteCollection: typeof localImpl.createWebsiteCollection = impl.createWebsiteCollection;
export const createWebsiteGroup: typeof localImpl.createWebsiteGroup = impl.createWebsiteGroup;
export const createWebsiteLink: typeof localImpl.createWebsiteLink = impl.createWebsiteLink;
export const deleteNotebook: typeof localImpl.deleteNotebook = impl.deleteNotebook;
export const deleteProject: typeof localImpl.deleteProject = impl.deleteProject;
export const deleteProjectGroup: typeof localImpl.deleteProjectGroup = impl.deleteProjectGroup;
export const deletePrompt: typeof localImpl.deletePrompt = impl.deletePrompt;
export const deleteWebsiteCollection: typeof localImpl.deleteWebsiteCollection = impl.deleteWebsiteCollection;
export const deleteWebsiteGroup: typeof localImpl.deleteWebsiteGroup = impl.deleteWebsiteGroup;
export const deleteWebsiteLink: typeof localImpl.deleteWebsiteLink = impl.deleteWebsiteLink;
export const duplicateWebsiteLink: typeof localImpl.duplicateWebsiteLink = impl.duplicateWebsiteLink;
export const ensureProfile: typeof localImpl.ensureProfile = impl.ensureProfile;
export const exportLocalData: typeof localImpl.exportLocalData = impl.exportLocalData;
export const fetchAccount: typeof localImpl.fetchAccount = impl.fetchAccount;
export const fetchAdminOverview: typeof localImpl.fetchAdminOverview = impl.fetchAdminOverview;
export const fetchMyProfile: typeof localImpl.fetchMyProfile = impl.fetchMyProfile;
export const fetchTenantNameMap: typeof localImpl.fetchTenantNameMap = impl.fetchTenantNameMap;
export const getProject: typeof localImpl.getProject = impl.getProject;
export const getWebsiteCollection: typeof localImpl.getWebsiteCollection = impl.getWebsiteCollection;
export const importLocalData: typeof localImpl.importLocalData = impl.importLocalData;
export const listAdminAudit: typeof localImpl.listAdminAudit = impl.listAdminAudit;
export const listAdminSharedNotebooks: typeof localImpl.listAdminSharedNotebooks = impl.listAdminSharedNotebooks;
export const listAdminSharedWebsiteLinks: typeof localImpl.listAdminSharedWebsiteLinks = impl.listAdminSharedWebsiteLinks;
export const listCommonWebsiteLinks: typeof localImpl.listCommonWebsiteLinks = impl.listCommonWebsiteLinks;
export const listAllProjects: typeof localImpl.listAllProjects = impl.listAllProjects;
export const listAllPrompts: typeof localImpl.listAllPrompts = impl.listAllPrompts;
export const listGlobalNotebooks: typeof localImpl.listGlobalNotebooks = impl.listGlobalNotebooks;
export const listNotebooks: typeof localImpl.listNotebooks = impl.listNotebooks;
export const listProjectGroups: typeof localImpl.listProjectGroups = impl.listProjectGroups;
export const listProjectPromptsAsAdmin: typeof localImpl.listProjectPromptsAsAdmin = impl.listProjectPromptsAsAdmin;
export const listProjects: typeof localImpl.listProjects = impl.listProjects;
export const listPrompts: typeof localImpl.listPrompts = impl.listPrompts;
export const listTenants: typeof localImpl.listTenants = impl.listTenants;
export const listWebsiteCollections: typeof localImpl.listWebsiteCollections = impl.listWebsiteCollections;
export const listWebsiteGroups: typeof localImpl.listWebsiteGroups = impl.listWebsiteGroups;
export const listWebsiteLinks: typeof localImpl.listWebsiteLinks = impl.listWebsiteLinks;
export const moveWebsiteLink: typeof localImpl.moveWebsiteLink = impl.moveWebsiteLink;
export const moveNotebook: typeof localImpl.moveNotebook = impl.moveNotebook;
export const renameNotebook: typeof localImpl.renameNotebook = impl.renameNotebook;
export const renameProjectGroup: typeof localImpl.renameProjectGroup = impl.renameProjectGroup;
export const renameWebsiteGroup: typeof localImpl.renameWebsiteGroup = impl.renameWebsiteGroup;
export const reorderGlobalNotebooks: typeof localImpl.reorderGlobalNotebooks = impl.reorderGlobalNotebooks;
export const reorderCommonWebsiteLinks: typeof localImpl.reorderCommonWebsiteLinks = impl.reorderCommonWebsiteLinks;
export const saveSharedNotebookToGlobal: typeof localImpl.saveSharedNotebookToGlobal = impl.saveSharedNotebookToGlobal;
export const saveSharedWebsiteLinkToCommon: typeof localImpl.saveSharedWebsiteLinkToCommon = impl.saveSharedWebsiteLinkToCommon;
export const shareNotebook: typeof localImpl.shareNotebook = impl.shareNotebook;
export const shareWebsiteLink: typeof localImpl.shareWebsiteLink = impl.shareWebsiteLink;
export const syncSharedNotebooks: typeof localImpl.syncSharedNotebooks = impl.syncSharedNotebooks;
export const syncSharedWebsiteLinks: typeof localImpl.syncSharedWebsiteLinks = impl.syncSharedWebsiteLinks;
export const updateAdminSharedNotebook: typeof localImpl.updateAdminSharedNotebook = impl.updateAdminSharedNotebook;
export const updateAdminSharedWebsiteLink: typeof localImpl.updateAdminSharedWebsiteLink = impl.updateAdminSharedWebsiteLink;
export const reorderPrompts: typeof localImpl.reorderPrompts = impl.reorderPrompts;
export const reorderWebsiteLinks: typeof localImpl.reorderWebsiteLinks = impl.reorderWebsiteLinks;
export const setTenantStatus: typeof localImpl.setTenantStatus = impl.setTenantStatus;
export const updateMyProfile: typeof localImpl.updateMyProfile = impl.updateMyProfile;
export const updateNotebookContent: typeof localImpl.updateNotebookContent = impl.updateNotebookContent;
export const updateNotebookPanelSize: typeof localImpl.updateNotebookPanelSize = impl.updateNotebookPanelSize;
export const updateProject: typeof localImpl.updateProject = impl.updateProject;
export const updatePrompt: typeof localImpl.updatePrompt = impl.updatePrompt;
export const updateWebsiteCollection: typeof localImpl.updateWebsiteCollection = impl.updateWebsiteCollection;
export const updateWebsiteLink: typeof localImpl.updateWebsiteLink = impl.updateWebsiteLink;

export { CloudDataError } from './data.types';
export type {
  AccountSnapshot,
  AdminOverview,
  AdminProjectRow,
  AdminPromptRow,
  NotebookPanelSize,
  PromptPatch,
  WebsiteLinkPatch,
} from './data.types';
