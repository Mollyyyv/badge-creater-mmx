# Task 6 修复复评（scoped re-review）

## F1（Critical）：main.js onCanvasPick 裸调用 onFillPick(p) 抛 ReferenceError

判定：**ADDRESSED**

修复 diff 将 `onFillPick(p)` 改为 `handlers.onFillPick(p)`（js/main.js L987）。经核实，`handlers` 定义于 js/main.js L801（`const handlers = {`），而 `onFillPick` 是其方法（L936），故 `handlers.onFillPick(p)` 为正确引用，裸调用的 ReferenceError 已被消除。

## 修复 diff 内新破坏

无。diff 仅包含这一行引用修正，未改动其它逻辑、状态或坐标链；未引入新的 Critical/Important 破坏。

## 结论

F1 已正确修复，修复范围干净，无新破坏。
