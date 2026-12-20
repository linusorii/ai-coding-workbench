import { createContext, createElement, useContext, type CSSProperties, type ReactNode } from 'react';

/**
 * 浮层层级分配（唯一规则：**按嵌套深度递增**）。
 *
 * 为什么不能用一张静态阶梯表：同一类组件既可能是容器、也可能是子层。
 *   · 表格菜单（Popover）开在「提示词内容编辑弹窗」（Dialog）里 → 菜单必须压住弹窗；
 *   · 记事本编辑器（浮层）开在「全局记事本弹窗」（Popover）里 → 编辑器必须压住下拉。
 * 两条要求方向相反，任何固定值都只能满足一边，于是必然出现「子层被容器遮挡」。
 *
 * 结构性做法：每个浮层内容组件在渲染时读取**当前嵌套深度**，取
 * `LAYER_BASE_Z + depth * 10`，并把 `depth + 1` 传给自己的子树。
 * 这样「后打开、嵌套更深的层」永远在容器之上，与打开顺序一致，不需要任何特例。
 *
 * 静态阶梯（120 / 190 / 200）仍保留给不在浮层内嵌套的特殊层：
 *   · 120 登录门槛、190 附件缩略图、200 原图预览。
 */
export const LAYER_BASE_Z = 160;
const LAYER_STEP = 10;

const LayerDepthContext = createContext(0);

/** 当前浮层应使用的 z-index */
export function useLayerZIndex(): number {
  return LAYER_BASE_Z + useContext(LayerDepthContext) * LAYER_STEP;
}

/** 浮层内容必须用它包住 children：其中再打开的浮层自动高一层 */
export function LayerScope({ children }: { children: ReactNode }): ReactNode {
  const depth = useContext(LayerDepthContext);
  return createElement(LayerDepthContext.Provider, { value: depth + 1 }, children);
}

/** 合并 z-index 到 style；调用方显式给的 zIndex 优先（仅极少数特例需要） */
export function layerStyle(z: number, style?: CSSProperties): CSSProperties {
  return { zIndex: z, ...style };
}
