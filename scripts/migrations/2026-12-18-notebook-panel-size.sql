-- 记事本弹窗记忆尺寸：NULL 表示该项未调整过（宽度用默认 880，高度自适应内容）。
-- 范围与前端最小/最大约束、本地服务校验保持一致。
-- 执行方式：MCP genie-baas db_exec_sql (mode=migrate)，逐条执行。

ALTER TABLE project_notebooks
  ADD COLUMN IF NOT EXISTS panel_width INTEGER
    CHECK (panel_width IS NULL OR (panel_width BETWEEN 420 AND 2400)),
  ADD COLUMN IF NOT EXISTS panel_height INTEGER
    CHECK (panel_height IS NULL OR (panel_height BETWEEN 240 AND 2000));

COMMENT ON COLUMN project_notebooks.panel_width IS '记事本编辑弹窗记忆宽度（px）；NULL = 默认宽度';
COMMENT ON COLUMN project_notebooks.panel_height IS '记事本编辑弹窗记忆高度（px）；NULL = 随内容自适应';
