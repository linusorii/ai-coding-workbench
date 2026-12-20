-- 共享内容模块（共享记事本 / 共享网站链接 / 常用网站链接）
-- 与 server/local-api.mjs 的本地实现保持同一套语义：
--   · 分享 = 复制快照（不是引用），用户分享默认 pending；平台分享直接 approved；
--   · 审核状态：pending / approved / invalid / disputed / deleted；仅 approved 对用户端下发；
--   · 同步：首次全量返回 approved，之后 since 增量返回 updated_at >= since 的变化行（含非 approved 墓碑）；
--   · 常用网站链接 = website_links.collection_id IS NULL（用户私有，不归属任何集合）。
-- 执行方式：MCP genie-baas db_exec_sql (mode=migrate)，逐条执行。

ALTER TABLE website_links ALTER COLUMN collection_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.shared_notebooks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  did TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '未命名记事本',
  content TEXT NOT NULL DEFAULT '',
  source_kind TEXT NOT NULL DEFAULT 'user' CHECK (source_kind IN ('user', 'platform')),
  source_owner_id TEXT,
  source_owner_name TEXT,
  source_owner_email TEXT,
  source_notebook_id BIGINT,
  source_project_id BIGINT,
  source_scope TEXT NOT NULL DEFAULT 'global' CHECK (source_scope IN ('global', 'project', 'platform')),
  source_context TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved', 'invalid', 'disputed', 'deleted')),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.shared_website_links (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  did TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  name TEXT,
  url TEXT,
  username TEXT,
  password TEXT,
  login_status TEXT NOT NULL DEFAULT 'not_logged_in' CHECK (login_status IN ('not_logged_in', 'active', 'expired')),
  source_kind TEXT NOT NULL DEFAULT 'user' CHECK (source_kind IN ('user', 'platform')),
  source_owner_id TEXT,
  source_owner_name TEXT,
  source_owner_email TEXT,
  source_collection_id BIGINT,
  source_collection_name TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved', 'invalid', 'disputed', 'deleted')),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shared_notebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shared_website_links ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shared_notebooks TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shared_website_links TO authenticated, anon;

-- 仅审核通过的内容或平台管理员可读；写入全部走下方 SECURITY DEFINER 函数（用户不能直写）
DROP POLICY IF EXISTS shared_notebooks_select ON public.shared_notebooks;
CREATE POLICY shared_notebooks_select ON public.shared_notebooks FOR SELECT TO authenticated, anon
  USING (review_status = 'approved' OR is_platform_admin());
DROP POLICY IF EXISTS shared_website_links_select ON public.shared_website_links;
CREATE POLICY shared_website_links_select ON public.shared_website_links FOR SELECT TO authenticated, anon
  USING (review_status = 'approved' OR is_platform_admin());

-- 常用网站链接（collection_id IS NULL）归本人读写：补一条覆盖全部动作的策略
DROP POLICY IF EXISTS website_links_common_all ON public.website_links;
CREATE POLICY website_links_common_all ON public.website_links FOR ALL TO authenticated, anon
  USING (owner_id = auth.uid() AND collection_id IS NULL)
  WITH CHECK (owner_id = auth.uid() AND is_active_tenant() AND collection_id IS NULL);

CREATE OR REPLACE FUNCTION public.shared_next_did(p_prefix TEXT)
RETURNS TEXT LANGUAGE sql VOLATILE AS $$
  SELECT p_prefix || '_' || substr(md5(random()::text || clock_timestamp()::text), 1, 24);
$$;

CREATE OR REPLACE FUNCTION public.shared_next_code(p_prefix TEXT, p_max BIGINT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT p_prefix || '-' || lpad((COALESCE(p_max, 0) + 1)::TEXT, 4, '0');
$$;

-- 记事本快照物化：附件引用 → 图片 data URL / 文件名文本（与本地版同构，云附件 data 列即 base64）
CREATE OR REPLACE FUNCTION public.shared_materialize_notebook(p_content TEXT, p_owner UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_out TEXT := COALESCE(p_content, '');
  v_match TEXT[];
  v_file RECORD;
BEGIN
  FOR v_match IN SELECT regexp_matches(v_out, '<a[^>]*data-attachment[^>]*data-file="([0-9]+)"[^>]*data-name="([^"]*)"[^>]*>.*?</a>', 'gi') LOOP
    SELECT name, mime, data INTO v_file FROM prompt_files WHERE id = v_match[1]::BIGINT AND owner_id = p_owner LIMIT 1;
    IF v_file IS NULL THEN
      v_out := regexp_replace(v_out, '<a[^>]*data-file="' || v_match[1] || '"[^>]*>.*?</a>', v_match[2], 'i');
    ELSIF v_file.mime LIKE 'image/%' AND COALESCE(v_file.data, '') <> '' THEN
      v_out := regexp_replace(v_out, '<a[^>]*data-file="' || v_match[1] || '"[^>]*>.*?</a>',
        '<img src="data:' || v_file.mime || ';base64,' || v_file.data || '" alt="' || COALESCE(v_file.name, v_match[2]) || '">', 'i');
    ELSE
      v_out := regexp_replace(v_out, '<a[^>]*data-file="' || v_match[1] || '"[^>]*>.*?</a>', COALESCE(v_file.name, v_match[2]), 'i');
    END IF;
  END LOOP;
  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.shared_now_iso()
RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
$$;

/* ------------------------------------------------------------------ 用户端：同步 / 分享 / 保存到我的 */

CREATE OR REPLACE FUNCTION public.shared_notebooks_sync(p_since TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_since TIMESTAMPTZ;
  v_full BOOLEAN := p_since IS NULL OR p_since = '';
  v_items JSONB;
BEGIN
  IF NOT v_full THEN
    BEGIN
      v_since := p_since::TIMESTAMPTZ;
    EXCEPTION WHEN others THEN
      v_full := TRUE;
    END;
  END IF;
  IF v_full THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) - 'source_owner_email' ORDER BY r.updated_at DESC, r.id DESC), '[]'::jsonb)
      INTO v_items
      FROM shared_notebooks r WHERE r.review_status = 'approved';
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(r) - 'source_owner_email' ORDER BY r.updated_at DESC, r.id DESC), '[]'::jsonb)
      INTO v_items
      FROM shared_notebooks r WHERE r.updated_at >= v_since;
  END IF;
  RETURN jsonb_build_object('items', v_items, 'server_time', shared_now_iso(), 'full', v_full);
END;
$$;

CREATE OR REPLACE FUNCTION public.shared_website_links_sync(p_since TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_since TIMESTAMPTZ;
  v_full BOOLEAN := p_since IS NULL OR p_since = '';
  v_items JSONB;
BEGIN
  IF NOT v_full THEN
    BEGIN
      v_since := p_since::TIMESTAMPTZ;
    EXCEPTION WHEN others THEN
      v_full := TRUE;
    END;
  END IF;
  IF v_full THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(r) - 'source_owner_email' ORDER BY r.updated_at DESC, r.id DESC), '[]'::jsonb)
      INTO v_items
      FROM shared_website_links r WHERE r.review_status = 'approved';
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(r) - 'source_owner_email' ORDER BY r.updated_at DESC, r.id DESC), '[]'::jsonb)
      INTO v_items
      FROM shared_website_links r WHERE r.updated_at >= v_since;
  END IF;
  RETURN jsonb_build_object('items', v_items, 'server_time', shared_now_iso(), 'full', v_full);
END;
$$;

CREATE OR REPLACE FUNCTION public.share_notebook_to_shared(p_notebook_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_nb project_notebooks%ROWTYPE;
  v_project projects%ROWTYPE;
  v_actor profiles%ROWTYPE;
  v_code_max BIGINT;
  v_row shared_notebooks%ROWTYPE;
  v_content TEXT;
BEGIN
  IF NOT is_active_tenant() THEN RAISE EXCEPTION '当前账号已停用'; END IF;
  SELECT * INTO v_nb FROM project_notebooks WHERE id = p_notebook_id AND owner_id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION '记事本不存在或无权分享'; END IF;
  IF COALESCE(trim(regexp_replace(v_nb.content, '<[^>]+>', '', 'g')), '') = ''
     AND COALESCE(v_nb.content, '') !~* '(data-attachment|<img)' THEN
    RAISE EXCEPTION '记事本内容为空，无法分享';
  END IF;
  v_content := shared_materialize_notebook(COALESCE(v_nb.content, ''), v_uid);
  IF octet_length(v_content) > 16 * 1024 * 1024 THEN
    RAISE EXCEPTION '记事本内附件过大，无法分享（含图片快照上限 16MB）';
  END IF;
  SELECT * INTO v_project FROM projects WHERE id = v_nb.project_id LIMIT 1;
  SELECT display_name, email INTO v_actor FROM profiles WHERE owner_id = v_uid LIMIT 1;
  SELECT COALESCE(MAX(SUBSTRING(code FROM '[0-9]+$')::BIGINT), 0) INTO v_code_max FROM shared_notebooks;
  INSERT INTO shared_notebooks (did, code, name, content, source_kind, source_owner_id, source_owner_name, source_owner_email,
    source_notebook_id, source_project_id, source_scope, source_context, review_status)
  VALUES (shared_next_did('shnb'), shared_next_code('SN', v_code_max), COALESCE(NULLIF(trim(v_nb.name), ''), '未命名记事本'), v_content,
    'user', v_uid::TEXT, COALESCE(v_actor.display_name, v_actor.email), v_actor.email,
    v_nb.id, v_nb.project_id,
    CASE WHEN v_nb.project_id IS NULL THEN 'global' ELSE 'project' END,
    CASE WHEN v_nb.project_id IS NULL THEN '全局记事本' ELSE COALESCE(v_project.name, '项目记事本') END,
    'pending')
  RETURNING * INTO v_row;
  INSERT INTO admin_audit (actor_id, actor_name, action, target, detail)
  VALUES (v_uid::TEXT, COALESCE(v_actor.display_name, v_actor.email), 'shared_notebook.share', v_row.code,
    jsonb_build_object('notebook_id', v_nb.id, 'project_id', v_nb.project_id));
  RETURN to_jsonb(v_row) - 'source_owner_email';
END;
$$;

CREATE OR REPLACE FUNCTION public.share_website_link_to_shared(p_link_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_link website_links%ROWTYPE;
  v_col website_collections%ROWTYPE;
  v_actor profiles%ROWTYPE;
  v_code_max BIGINT;
  v_row shared_website_links%ROWTYPE;
BEGIN
  IF NOT is_active_tenant() THEN RAISE EXCEPTION '当前账号已停用'; END IF;
  SELECT * INTO v_link FROM website_links WHERE id = p_link_id AND owner_id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION '网站链接不存在或无权分享'; END IF;
  IF COALESCE(v_link.url, '') = '' THEN RAISE EXCEPTION '请先填写有效的网站链接再分享'; END IF;
  SELECT * INTO v_col FROM website_collections WHERE id = v_link.collection_id LIMIT 1;
  SELECT display_name, email INTO v_actor FROM profiles WHERE owner_id = v_uid LIMIT 1;
  SELECT COALESCE(MAX(SUBSTRING(code FROM '[0-9]+$')::BIGINT), 0) INTO v_code_max FROM shared_website_links;
  INSERT INTO shared_website_links (did, code, name, url, username, password, login_status, source_kind,
    source_owner_id, source_owner_name, source_owner_email, source_collection_id, source_collection_name, review_status)
  VALUES (shared_next_did('shwl'), shared_next_code('SL', v_code_max), v_link.name, v_link.url, v_link.username, v_link.password,
    'not_logged_in', 'user', v_uid::TEXT, COALESCE(v_actor.display_name, v_actor.email), v_actor.email,
    v_link.collection_id, COALESCE(v_col.name, '常用网站链接'), 'pending')
  RETURNING * INTO v_row;
  INSERT INTO admin_audit (actor_id, actor_name, action, target, detail)
  VALUES (v_uid::TEXT, COALESCE(v_actor.display_name, v_actor.email), 'shared_website_link.share', v_row.code,
    jsonb_build_object('link_id', v_link.id, 'collection_id', v_link.collection_id));
  RETURN to_jsonb(v_row) - 'source_owner_email';
END;
$$;

CREATE OR REPLACE FUNCTION public.save_shared_notebook_to_global(p_shared_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_shared shared_notebooks%ROWTYPE;
  v_sort INTEGER;
  v_row project_notebooks%ROWTYPE;
BEGIN
  IF NOT is_active_tenant() THEN RAISE EXCEPTION '当前账号已停用'; END IF;
  SELECT * INTO v_shared FROM shared_notebooks WHERE id = p_shared_id AND review_status = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION '共享记事本不存在或未通过审核'; END IF;
  SELECT COALESCE(MAX(sort_order), 0) + 1 INTO v_sort FROM project_notebooks WHERE owner_id = v_uid AND project_id IS NULL;
  INSERT INTO project_notebooks (owner_id, project_id, name, content, sort_order)
  VALUES (v_uid, NULL, v_shared.name, v_shared.content, v_sort)
  RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_shared_website_link_to_common(p_shared_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_shared shared_website_links%ROWTYPE;
  v_sort INTEGER;
  v_code_max BIGINT;
  v_row website_links%ROWTYPE;
BEGIN
  IF NOT is_active_tenant() THEN RAISE EXCEPTION '当前账号已停用'; END IF;
  SELECT * INTO v_shared FROM shared_website_links WHERE id = p_shared_id AND review_status = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION '共享网站链接不存在或未通过审核'; END IF;
  SELECT COALESCE(MAX(sort_order), 0) + 1 INTO v_sort FROM website_links WHERE owner_id = v_uid AND collection_id IS NULL;
  SELECT COALESCE(MAX(SUBSTRING(code FROM '[0-9]+$')::BIGINT), 0) INTO v_code_max
    FROM website_links WHERE owner_id = v_uid AND collection_id IS NULL;
  INSERT INTO website_links (did, code, owner_id, collection_id, login_status, name, url, username, password,
    keepalive_enabled, keepalive_interval_minutes, sort_order)
  VALUES (shared_next_did('wlnk'), shared_next_code('WL', v_code_max), v_uid, NULL, 'not_logged_in',
    v_shared.name, v_shared.url, v_shared.username, v_shared.password, FALSE, NULL, v_sort)
  RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

/* ------------------------------------------------------------------ 常用网站链接（collection_id IS NULL） */

CREATE OR REPLACE FUNCTION public.list_common_website_links()
RETURNS SETOF website_links LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM website_links WHERE owner_id = auth.uid() AND collection_id IS NULL ORDER BY sort_order DESC, id DESC;
$$;

CREATE OR REPLACE FUNCTION public.create_common_website_link(p_sort_order INTEGER DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_sort INTEGER;
  v_code_max BIGINT;
  v_row website_links%ROWTYPE;
BEGIN
  IF NOT is_active_tenant() THEN RAISE EXCEPTION '当前账号已停用'; END IF;
  SELECT COALESCE(MAX(sort_order), 0) + 1 INTO v_sort FROM website_links WHERE owner_id = v_uid AND collection_id IS NULL;
  SELECT COALESCE(MAX(SUBSTRING(code FROM '[0-9]+$')::BIGINT), 0) INTO v_code_max
    FROM website_links WHERE owner_id = v_uid AND collection_id IS NULL;
  INSERT INTO website_links (did, code, owner_id, collection_id, login_status, keepalive_enabled, sort_order)
  VALUES (shared_next_did('wlnk'), shared_next_code('WL', v_code_max), v_uid, NULL, 'not_logged_in', FALSE,
    CASE WHEN COALESCE(p_sort_order, 0) > 0 THEN p_sort_order ELSE v_sort END)
  RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.reorder_common_website_links(p_ids BIGINT[])
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_i INTEGER := 0;
BEGIN
  IF NOT is_active_tenant() THEN RAISE EXCEPTION '当前账号已停用'; END IF;
  FOR v_i IN 1 .. COALESCE(array_length(p_ids, 1), 0) LOOP
    UPDATE website_links SET sort_order = array_length(p_ids, 1) - (v_i - 1), updated_at = now()
      WHERE id = p_ids[v_i] AND owner_id = auth.uid() AND collection_id IS NULL;
  END LOOP;
END;
$$;

/* ------------------------------------------------------------------ 总后台：共享内容审核与平台分享 */

CREATE OR REPLACE FUNCTION public.admin_list_shared_notebooks()
RETURNS SETOF shared_notebooks LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM shared_notebooks WHERE is_platform_admin() AND review_status <> 'deleted' ORDER BY updated_at DESC, id DESC;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_platform_shared_notebook(p_name TEXT, p_content TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_code_max BIGINT;
  v_row shared_notebooks%ROWTYPE;
  v_name TEXT := trim(COALESCE(p_name, ''));
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION '需要平台管理员权限'; END IF;
  IF v_name = '' THEN RAISE EXCEPTION '共享记事本名称不能为空'; END IF;
  IF COALESCE(trim(regexp_replace(COALESCE(p_content, ''), '<[^>]+>', '', 'g')), '') = ''
     AND COALESCE(p_content, '') !~* '(<img|<table)' THEN
    RAISE EXCEPTION '共享记事本内容不能为空';
  END IF;
  SELECT COALESCE(MAX(SUBSTRING(code FROM '[0-9]+$')::BIGINT), 0) INTO v_code_max FROM shared_notebooks;
  INSERT INTO shared_notebooks (did, code, name, content, source_kind, source_owner_id, source_owner_name, source_owner_email,
    source_scope, source_context, review_status, reviewed_by, reviewed_at)
  VALUES (shared_next_did('shnb'), shared_next_code('SN', v_code_max), v_name, p_content, 'platform', 'platform',
    COALESCE((SELECT display_name FROM profiles WHERE owner_id = auth.uid()), '平台管理员'),
    (SELECT email FROM profiles WHERE owner_id = auth.uid()), 'platform', '平台分享', 'approved', auth.uid()::TEXT, now())
  RETURNING * INTO v_row;
  INSERT INTO admin_audit (actor_id, actor_name, action, target, detail)
  VALUES (auth.uid()::TEXT, COALESCE(v_row.source_owner_name, '平台管理员'), 'shared_notebook.create_platform', v_row.code,
    jsonb_build_object('name', v_row.name));
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_shared_notebook(p_id BIGINT, p_patch JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row shared_notebooks%ROWTYPE;
  v_status TEXT := p_patch->>'review_status';
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION '需要平台管理员权限'; END IF;
  SELECT * INTO v_row FROM shared_notebooks WHERE id = p_id AND review_status <> 'deleted';
  IF NOT FOUND THEN RAISE EXCEPTION '共享记事本不存在'; END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('pending', 'approved', 'invalid', 'disputed', 'deleted') THEN
    RAISE EXCEPTION '审核状态不合法';
  END IF;
  UPDATE shared_notebooks SET
    name = COALESCE(NULLIF(trim(p_patch->>'name'), ''), name),
    content = COALESCE(p_patch->>'content', content),
    review_status = COALESCE(v_status, review_status),
    reviewed_by = CASE WHEN v_status IS NOT NULL THEN auth.uid()::TEXT ELSE reviewed_by END,
    reviewed_at = CASE WHEN v_status IS NOT NULL THEN now() ELSE reviewed_at END,
    updated_at = now()
  WHERE id = p_id RETURNING * INTO v_row;
  INSERT INTO admin_audit (actor_id, actor_name, action, target, detail)
  VALUES (auth.uid()::TEXT, (SELECT display_name FROM profiles WHERE owner_id = auth.uid()), 
    CASE WHEN v_status IS NOT NULL THEN 'shared_notebook.review' ELSE 'shared_notebook.update' END,
    v_row.code, jsonb_build_object('review_status', v_row.review_status));
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_shared_website_links()
RETURNS SETOF shared_website_links LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM shared_website_links WHERE is_platform_admin() AND review_status <> 'deleted' ORDER BY updated_at DESC, id DESC;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_platform_shared_website_link(p_input JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_code_max BIGINT;
  v_row shared_website_links%ROWTYPE;
  v_url TEXT := trim(COALESCE(p_input->>'url', ''));
  v_status TEXT := COALESCE(NULLIF(p_input->>'login_status', ''), 'not_logged_in');
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION '需要平台管理员权限'; END IF;
  IF v_url !~* '^https?://' THEN RAISE EXCEPTION '请输入以 http:// 或 https:// 开头的有效网址'; END IF;
  IF v_status NOT IN ('not_logged_in', 'active', 'expired') THEN RAISE EXCEPTION '登录状态不合法'; END IF;
  SELECT COALESCE(MAX(SUBSTRING(code FROM '[0-9]+$')::BIGINT), 0) INTO v_code_max FROM shared_website_links;
  INSERT INTO shared_website_links (did, code, name, url, username, password, login_status, source_kind,
    source_owner_id, source_owner_name, source_owner_email, source_collection_id, source_collection_name,
    review_status, reviewed_by, reviewed_at)
  VALUES (shared_next_did('shwl'), shared_next_code('SL', v_code_max), NULLIF(trim(p_input->>'name'), ''), v_url,
    NULLIF(trim(p_input->>'username'), ''), p_input->>'password', v_status, 'platform', 'platform',
    COALESCE((SELECT display_name FROM profiles WHERE owner_id = auth.uid()), '平台管理员'),
    (SELECT email FROM profiles WHERE owner_id = auth.uid()), NULL, '平台分享', 'approved', auth.uid()::TEXT, now())
  RETURNING * INTO v_row;
  INSERT INTO admin_audit (actor_id, actor_name, action, target, detail)
  VALUES (auth.uid()::TEXT, COALESCE(v_row.source_owner_name, '平台管理员'), 'shared_website_link.create_platform', v_row.code,
    jsonb_build_object('name', v_row.name, 'url', v_row.url));
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_shared_website_link(p_id BIGINT, p_patch JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row shared_website_links%ROWTYPE;
  v_status TEXT := p_patch->>'review_status';
  v_login TEXT := p_patch->>'login_status';
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION '需要平台管理员权限'; END IF;
  SELECT * INTO v_row FROM shared_website_links WHERE id = p_id AND review_status <> 'deleted';
  IF NOT FOUND THEN RAISE EXCEPTION '共享网站链接不存在'; END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('pending', 'approved', 'invalid', 'disputed', 'deleted') THEN
    RAISE EXCEPTION '审核状态不合法';
  END IF;
  IF v_login IS NOT NULL AND v_login NOT IN ('not_logged_in', 'active', 'expired') THEN
    RAISE EXCEPTION '登录状态不合法';
  END IF;
  IF p_patch ? 'url' AND COALESCE(p_patch->>'url', '') !~* '^https?://' THEN
    RAISE EXCEPTION '请输入以 http:// 或 https:// 开头的有效网址';
  END IF;
  UPDATE shared_website_links SET
    name = CASE WHEN p_patch ? 'name' THEN NULLIF(trim(p_patch->>'name'), '') ELSE name END,
    url = COALESCE(p_patch->>'url', url),
    username = CASE WHEN p_patch ? 'username' THEN NULLIF(trim(p_patch->>'username'), '') ELSE username END,
    password = CASE WHEN p_patch ? 'password' THEN NULLIF(p_patch->>'password', '') ELSE password END,
    login_status = COALESCE(v_login, login_status),
    review_status = COALESCE(v_status, review_status),
    reviewed_by = CASE WHEN v_status IS NOT NULL THEN auth.uid()::TEXT ELSE reviewed_by END,
    reviewed_at = CASE WHEN v_status IS NOT NULL THEN now() ELSE reviewed_at END,
    updated_at = now()
  WHERE id = p_id RETURNING * INTO v_row;
  INSERT INTO admin_audit (actor_id, actor_name, action, target, detail)
  VALUES (auth.uid()::TEXT, (SELECT display_name FROM profiles WHERE owner_id = auth.uid()),
    CASE WHEN v_status IS NOT NULL THEN 'shared_website_link.review' ELSE 'shared_website_link.update' END,
    v_row.code, jsonb_build_object('review_status', v_row.review_status));
  RETURN to_jsonb(v_row);
END;
$$;
