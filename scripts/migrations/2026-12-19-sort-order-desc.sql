-- 列表顺序语义统一：sort_order 数值越大越靠前（倒序渲染），新建取 max+1 落在最上方，
-- 拖拽后按视觉顺序写入「总数 → 1」的递减编号，序号列最上方为最大号。
--
-- 本地实现的同一规则见 server/local-api.mjs 的 sortByDesc 与 src/lib/sortOrder.ts；
-- 这里把云端两个调序函数对齐到同一方向，避免切换运行模式后列表顺序与拖拽结果反转。
--
-- 注意：云端接口当前不可直连（网关 403），本脚本未在云库执行；切换云端前必须先执行本迁移，
-- 否则 reorder_prompts / reorder_website_links 仍按 1..n 升序写入，而前端按倒序渲染，拖拽一次就会翻转。

CREATE OR REPLACE FUNCTION reorder_prompts(p_project_id bigint, p_ids bigint[]) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  item record;
  total int := coalesce(array_length(p_ids, 1), 0);
BEGIN
  FOR item IN SELECT t.id AS pid, t.ord AS pos FROM unnest(p_ids) WITH ORDINALITY AS t(id, ord)
  LOOP
    UPDATE prompts SET sort_order = total - item.pos + 1
      WHERE id = item.pid AND project_id = p_project_id;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION reorder_website_links(p_collection_id bigint, p_ids bigint[]) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  item record;
  total int := coalesce(array_length(p_ids, 1), 0);
BEGIN
  FOR item IN SELECT t.id AS lid, t.ord AS pos FROM unnest(p_ids) WITH ORDINALITY AS t(id, ord)
  LOOP
    UPDATE website_links SET sort_order = total - item.pos + 1
      WHERE id = item.lid AND collection_id = p_collection_id;
  END LOOP;
END $$;
