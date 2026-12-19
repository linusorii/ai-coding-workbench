-- 资源 › 网站链接：彻底移除「分类」「标签」字段（列表、弹窗、接口、数据表均不再保留）。
-- 说明：did / code（业务编号）保留以维持唯一性与可追溯性，仅界面不再展示编号。
ALTER TABLE website_links DROP CONSTRAINT IF EXISTS website_links_category_check;
ALTER TABLE website_links DROP CONSTRAINT IF EXISTS website_links_tags_check;
ALTER TABLE website_links DROP COLUMN IF EXISTS category;
ALTER TABLE website_links DROP COLUMN IF EXISTS tags;
