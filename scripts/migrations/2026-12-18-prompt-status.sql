-- 提示词状态：稳定英文枚举码，默认 pending（待处理）。
-- 旧行自动获得默认值；写入非法值由 CHECK 约束拒绝。
-- 执行方式：MCP genie-baas db_exec_sql (mode=migrate)，逐条执行。

ALTER TABLE prompts ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'prompts_status_check'
  ) THEN
    ALTER TABLE prompts ADD CONSTRAINT prompts_status_check
      CHECK (status IN ('pending', 'ready', 'in_progress', 'done', 'paused', 'invalid'));
  END IF;
END $$;

COMMENT ON COLUMN prompts.status IS '处理状态：pending 待处理 / ready 待使用 / in_progress 进行中 / done 已完成 / paused 暂停 / invalid 无效';
