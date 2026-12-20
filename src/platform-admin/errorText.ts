/** 把未知异常转成一行可读文案（总后台各弹出层共用） */
export function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}
