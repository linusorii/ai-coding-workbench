-- 资源 › 网站链接：分组 / 集合 / 网站链接三张表 + RLS + 业务编号触发器 + 排序 RPC。
-- 与 prompts / project_notebooks 同构：owner_id 隔离、平台管理员只读、停用租户禁止写入。
-- 所有表含 did / code / created_at / updated_at；did 与业务编号在写入时生成并靠唯一约束保证唯一。
-- 执行方式：MCP genie-baas db_exec_sql (mode=migrate)，逐条执行。

CREATE TABLE IF NOT EXISTS website_groups (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  did TEXT NOT NULL DEFAULT ('wgrp_' || substring(md5(random()::text || clock_timestamp()::text), 1, 24)),
  code TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL DEFAULT auth.uid(),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS website_groups_did_key ON website_groups (did);
CREATE UNIQUE INDEX IF NOT EXISTS website_groups_owner_code_key ON website_groups (owner_id, code);

CREATE TABLE IF NOT EXISTS website_collections (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  did TEXT NOT NULL DEFAULT ('wcol_' || substring(md5(random()::text || clock_timestamp()::text), 1, 24)),
  code TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL DEFAULT auth.uid(),
  owner_name TEXT,
  name TEXT NOT NULL,
  description TEXT,
  group_id BIGINT REFERENCES website_groups(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS website_collections_did_key ON website_collections (did);
CREATE UNIQUE INDEX IF NOT EXISTS website_collections_owner_code_key ON website_collections (owner_id, code);

CREATE TABLE IF NOT EXISTS website_links (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  did TEXT NOT NULL DEFAULT ('wlnk_' || substring(md5(random()::text || clock_timestamp()::text), 1, 24)),
  code TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL DEFAULT auth.uid(),
  collection_id BIGINT NOT NULL REFERENCES website_collections(id) ON DELETE CASCADE,
  login_status TEXT NOT NULL DEFAULT 'not_logged_in',
  name TEXT,
  category TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  url TEXT,
  username TEXT,
  password TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT website_links_login_status_check CHECK (login_status IN ('not_logged_in', 'active', 'expired')),
  CONSTRAINT website_links_category_check CHECK (
    category IS NULL OR category IN ('dev', 'ai', 'design', 'productivity', 'cloud', 'media', 'learning', 'other')
  ),
  CONSTRAINT website_links_url_check CHECK (url IS NULL OR url ~* '^https?://'),
  CONSTRAINT website_links_tags_check CHECK (array_length(tags, 1) IS NULL OR array_length(tags, 1) <= 12)
);
CREATE UNIQUE INDEX IF NOT EXISTS website_links_did_key ON website_links (did);
CREATE UNIQUE INDEX IF NOT EXISTS website_links_collection_code_key ON website_links (collection_id, code);
CREATE INDEX IF NOT EXISTS website_links_collection_sort_idx ON website_links (collection_id, sort_order);

/* ------------------------------------------------------------ 写入触发器 */

CREATE OR REPLACE FUNCTION website_assign_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  prefix text;
  scope bigint;
  next_n bigint;
BEGIN
  IF TG_TABLE_NAME = 'website_groups' THEN
    prefix := 'WG';
    IF NEW.code <> '' THEN RETURN NEW; END IF;
    SELECT COALESCE(max(substring(code FROM 4)::bigint), 0) + 1 INTO next_n
      FROM website_groups WHERE owner_id = NEW.owner_id AND code ~ '^WG-[0-9]+$';
    NEW.code := prefix || '-' || lpad(next_n::text, 4, '0');
  ELSIF TG_TABLE_NAME = 'website_collections' THEN
    prefix := 'WC';
    IF NEW.owner_name IS NULL THEN
      SELECT display_name INTO NEW.owner_name FROM profiles WHERE owner_id = NEW.owner_id;
    END IF;
    IF NEW.code <> '' THEN RETURN NEW; END IF;
    SELECT COALESCE(max(substring(code FROM 4)::bigint), 0) + 1 INTO next_n
      FROM website_collections WHERE owner_id = NEW.owner_id AND code ~ '^WC-[0-9]+$';
    NEW.code := prefix || '-' || lpad(next_n::text, 4, '0');
  ELSIF TG_TABLE_NAME = 'website_links' THEN
    prefix := 'WL';
    scope := NEW.collection_id;
    IF NEW.code <> '' THEN RETURN NEW; END IF;
    SELECT COALESCE(max(substring(code FROM 4)::bigint), 0) + 1 INTO next_n
      FROM website_links WHERE collection_id = scope AND code ~ '^WL-[0-9]+$';
    NEW.code := prefix || '-' || lpad(next_n::text, 4, '0');
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS website_groups_assign_code ON website_groups;
CREATE TRIGGER website_groups_assign_code BEFORE INSERT ON website_groups
FOR EACH ROW EXECUTE FUNCTION website_assign_code();

DROP TRIGGER IF EXISTS website_collections_assign_code ON website_collections;
CREATE TRIGGER website_collections_assign_code BEFORE INSERT ON website_collections
FOR EACH ROW EXECUTE FUNCTION website_assign_code();

DROP TRIGGER IF EXISTS website_links_assign_code ON website_links;
CREATE TRIGGER website_links_assign_code BEFORE INSERT ON website_links
FOR EACH ROW EXECUTE FUNCTION website_assign_code();

CREATE OR REPLACE FUNCTION touch_website_row() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS website_groups_touch ON website_groups;
CREATE TRIGGER website_groups_touch BEFORE UPDATE ON website_groups
FOR EACH ROW EXECUTE FUNCTION touch_website_row();

DROP TRIGGER IF EXISTS website_collections_touch ON website_collections;
CREATE TRIGGER website_collections_touch BEFORE UPDATE ON website_collections
FOR EACH ROW EXECUTE FUNCTION touch_website_row();

DROP TRIGGER IF EXISTS website_links_touch ON website_links;
CREATE TRIGGER website_links_touch BEFORE UPDATE ON website_links
FOR EACH ROW EXECUTE FUNCTION touch_website_row();

/* ------------------------------------------------------------ RLS */

ALTER TABLE website_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_links ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.website_groups TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.website_collections TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.website_links TO authenticated, anon;

CREATE POLICY website_groups_select ON website_groups FOR SELECT TO authenticated, anon
  USING (owner_id = auth.uid() OR is_platform_admin());
CREATE POLICY website_groups_insert ON website_groups FOR INSERT TO authenticated, anon
  WITH CHECK (owner_id = auth.uid() AND is_active_tenant());
CREATE POLICY website_groups_update ON website_groups FOR UPDATE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant())
  WITH CHECK (owner_id = auth.uid() AND is_active_tenant());
CREATE POLICY website_groups_delete ON website_groups FOR DELETE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant());

CREATE POLICY website_collections_select ON website_collections FOR SELECT TO authenticated, anon
  USING (owner_id = auth.uid() OR is_platform_admin());
CREATE POLICY website_collections_insert ON website_collections FOR INSERT TO authenticated, anon
  WITH CHECK (
    owner_id = auth.uid()
    AND is_active_tenant()
    AND (group_id IS NULL OR EXISTS (SELECT 1 FROM website_groups g WHERE g.id = group_id AND g.owner_id = auth.uid()))
  );
CREATE POLICY website_collections_update ON website_collections FOR UPDATE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant())
  WITH CHECK (
    owner_id = auth.uid()
    AND is_active_tenant()
    AND (group_id IS NULL OR EXISTS (SELECT 1 FROM website_groups g WHERE g.id = group_id AND g.owner_id = auth.uid()))
  );
CREATE POLICY website_collections_delete ON website_collections FOR DELETE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant());

CREATE POLICY website_links_select ON website_links FOR SELECT TO authenticated, anon
  USING (owner_id = auth.uid() OR is_platform_admin());
CREATE POLICY website_links_insert ON website_links FOR INSERT TO authenticated, anon
  WITH CHECK (
    owner_id = auth.uid()
    AND is_active_tenant()
    AND EXISTS (SELECT 1 FROM website_collections c WHERE c.id = collection_id AND c.owner_id = auth.uid())
  );
CREATE POLICY website_links_update ON website_links FOR UPDATE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant())
  WITH CHECK (owner_id = auth.uid() AND is_active_tenant());
CREATE POLICY website_links_delete ON website_links FOR DELETE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant());

/* ------------------------------------------------------------ 排序 RPC */

CREATE OR REPLACE FUNCTION arrange_website_groups(p_ids bigint[]) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE item record;
BEGIN
  FOR item IN SELECT t.id AS gid, t.ord AS pos FROM unnest(p_ids) WITH ORDINALITY AS t(id, ord)
  LOOP
    UPDATE website_groups SET sort_order = item.pos::int WHERE id = item.gid;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION arrange_website_collections(p_items jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT (e->>'id')::bigint AS cid, NULLIF(e->>'group_id', '')::bigint AS gid, (e->>'sort_order')::int AS ord
    FROM jsonb_array_elements(p_items) AS e
  LOOP
    UPDATE website_collections SET group_id = item.gid, sort_order = item.ord WHERE id = item.cid;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION reorder_website_links(p_collection_id bigint, p_ids bigint[]) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE item record;
BEGIN
  FOR item IN SELECT t.id AS lid, t.ord AS pos FROM unnest(p_ids) WITH ORDINALITY AS t(id, ord)
  LOOP
    UPDATE website_links SET sort_order = item.pos::int
      WHERE id = item.lid AND collection_id = p_collection_id;
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION arrange_website_groups(bigint[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION arrange_website_collections(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION reorder_website_links(bigint, bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION arrange_website_groups(bigint[]) TO authenticated;
GRANT EXECUTE ON FUNCTION arrange_website_collections(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION reorder_website_links(bigint, bigint[]) TO authenticated;
