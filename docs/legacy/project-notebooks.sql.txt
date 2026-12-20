-- 项目记事本 + 全局记事本：project_id 为 NULL 表示全局（不属于任何项目）。
-- 取代先前计划的 projects.notes 单列方案（该列从未创建、无数据，无需迁移）。
-- 执行方式：MCP genie-baas db_exec_sql (mode=migrate)，逐条执行。

CREATE TABLE IF NOT EXISTS project_notebooks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT auth.uid(),
  -- 允许 NULL：NULL = 全局记事本（不属于任何项目）
  project_id BIGINT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE project_notebooks ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_notebooks TO authenticated, anon;

CREATE POLICY notebooks_select ON project_notebooks FOR SELECT TO authenticated, anon
  USING (owner_id = auth.uid() OR is_platform_admin());

CREATE POLICY notebooks_insert ON project_notebooks FOR INSERT TO authenticated, anon
  WITH CHECK (
    owner_id = auth.uid()
    AND is_active_tenant()
    AND (
      project_id IS NULL  -- 全局记事本
      OR EXISTS (SELECT 1 FROM projects p WHERE p.id = project_id AND p.owner_id = auth.uid())
    )
  );

CREATE POLICY notebooks_update ON project_notebooks FOR UPDATE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant())
  WITH CHECK (owner_id = auth.uid() AND is_active_tenant());

CREATE POLICY notebooks_delete ON project_notebooks FOR DELETE TO authenticated, anon
  USING (owner_id = auth.uid() AND is_active_tenant());

-- 默认排序：同项目内追加到末尾
CREATE OR REPLACE FUNCTION assign_notebook_sort() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.sort_order IS NULL OR NEW.sort_order = 0 THEN
    SELECT COALESCE(max(sort_order), 0) + 1 INTO NEW.sort_order
    FROM project_notebooks WHERE project_id = NEW.project_id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS project_notebooks_assign_sort ON project_notebooks;
CREATE TRIGGER project_notebooks_assign_sort BEFORE INSERT ON project_notebooks
FOR EACH ROW EXECUTE FUNCTION assign_notebook_sort();

-- 标签拖拽排序：一次重写整组 sort_order（SECURITY INVOKER，UPDATE 仍走 RLS）
CREATE OR REPLACE FUNCTION arrange_notebooks(p_project_id bigint, p_ids bigint[]) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT t.id AS nid, t.ord AS pos
    FROM unnest(p_ids) WITH ORDINALITY AS t(id, ord)
  LOOP
    UPDATE project_notebooks SET sort_order = item.pos::int
    WHERE id = item.nid AND project_id = p_project_id;
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION arrange_notebooks(bigint, bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION arrange_notebooks(bigint, bigint[]) TO authenticated;
