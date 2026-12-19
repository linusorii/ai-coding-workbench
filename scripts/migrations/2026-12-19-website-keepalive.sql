-- 网站链接：登录态保活（站点级开关与间隔 + 上次保活结果）+ 每用户全局设置（默认间隔、托盘常驻后台）。
-- 与本地 db.json 的 website_links.keepalive_* 字段、settings.keepalive 同构。
-- 注意：云端端点当前 403「链接不完整」，本迁移尚未在云端执行；切换云端模式前必须先跑本文件。
-- 执行方式：MCP genie-baas db_exec_sql (mode=migrate)，逐条执行。

ALTER TABLE website_links ADD COLUMN IF NOT EXISTS keepalive_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE website_links ADD COLUMN IF NOT EXISTS keepalive_interval_minutes INTEGER;
ALTER TABLE website_links ADD COLUMN IF NOT EXISTS keepalive_last_at TIMESTAMPTZ;
ALTER TABLE website_links ADD COLUMN IF NOT EXISTS keepalive_last_result TEXT;

-- 间隔约束与本地一致：5–1440 分钟的整数；NULL 表示跟随全局默认
ALTER TABLE website_links DROP CONSTRAINT IF EXISTS website_links_keepalive_interval_check;
ALTER TABLE website_links ADD CONSTRAINT website_links_keepalive_interval_check
  CHECK (keepalive_interval_minutes IS NULL OR (keepalive_interval_minutes >= 5 AND keepalive_interval_minutes <= 1440));

ALTER TABLE website_links DROP CONSTRAINT IF EXISTS website_links_keepalive_result_check;
ALTER TABLE website_links ADD CONSTRAINT website_links_keepalive_result_check
  CHECK (keepalive_last_result IS NULL OR keepalive_last_result IN ('ok', 'login_required', 'unreachable', 'error'));

-- 每用户全局设置（表数据必须有 did / created_at / updated_at）
CREATE TABLE IF NOT EXISTS user_settings (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  did TEXT NOT NULL DEFAULT ('uset_' || substring(md5(random()::text || clock_timestamp()::text), 1, 24)),
  owner_id TEXT NOT NULL DEFAULT auth.uid(),
  keepalive_default_interval_minutes INTEGER NOT NULL DEFAULT 60,
  keepalive_tray_background BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_settings_did_key ON user_settings (did);
CREATE UNIQUE INDEX IF NOT EXISTS user_settings_owner_key ON user_settings (owner_id);
ALTER TABLE user_settings DROP CONSTRAINT IF EXISTS user_settings_interval_check;
ALTER TABLE user_settings ADD CONSTRAINT user_settings_interval_check
  CHECK (keepalive_default_interval_minutes >= 5 AND keepalive_default_interval_minutes <= 1440);

ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_settings_select_own ON user_settings;
CREATE POLICY user_settings_select_own ON user_settings
  FOR SELECT USING (owner_id = auth.uid() OR is_platform_admin());

DROP POLICY IF EXISTS user_settings_insert_own ON user_settings;
CREATE POLICY user_settings_insert_own ON user_settings
  FOR INSERT WITH CHECK (owner_id = auth.uid() AND is_active_tenant());

DROP POLICY IF EXISTS user_settings_update_own ON user_settings;
CREATE POLICY user_settings_update_own ON user_settings
  FOR UPDATE USING (owner_id = auth.uid() AND is_active_tenant())
  WITH CHECK (owner_id = auth.uid() AND is_active_tenant());

DROP POLICY IF EXISTS user_settings_delete_own ON user_settings;
CREATE POLICY user_settings_delete_own ON user_settings
  FOR DELETE USING (owner_id = auth.uid() AND is_active_tenant());

-- 更新时间触发器：沿用既有 touch_updated_at（若项目内该函数名不同，按既有迁移文件里的同名函数替换）
DROP TRIGGER IF EXISTS user_settings_touch_updated_at ON user_settings;
CREATE TRIGGER user_settings_touch_updated_at
  BEFORE UPDATE ON user_settings
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
