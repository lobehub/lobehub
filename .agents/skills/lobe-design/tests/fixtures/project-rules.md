# 项目层设计规则（upstream.mjs 回归样例）

## R-01 — 图标与文字并排时按渲染结果核对对齐

CSS 中线相等不代表看起来居中；看贴身截图，在所属层修，不给单个实例加像素位移。

Scope: generic
Layer: rule
Source: 用户纠正（返回行的图标偏上）。

## R-02 — 结算页沿用本产品的套餐命名

套餐名、价格单位与销售合同保持一致。

Scope: project
Layer: rule
Source: 用户纠正。

## R-03 — 卡片圆角再小一点

Scope: generic
Layer: style
Source: 设计评审口味。

## R-04 — 内部工单系统的筛选栏放在表格上方

Scope: generic
Layer: rule
Source: 用户纠正。

## R-05 — 空态必须给出第一个动作

Scope: generic
Layer: lint
Enforcement: 空态组件没有 action 时报错。

## R-06 — 日期选择器提前换行的绕法

组件 bug：估宽偏窄导致提前换行，外层先给固定宽度。

Scope: generic
Layer: rule
Source: 用户纠正。

## R-07 — 一屏只有一个主操作

同一屏能指出唯一的主按钮，其余降为次要样式。

Scope: generic
Source: 审查复发。
