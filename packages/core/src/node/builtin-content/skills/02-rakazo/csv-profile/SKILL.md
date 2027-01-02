---
name: CSV 体检
description: 运行脚本统计 CSV 的行数、列数、空白字段和行宽异常。
---

先通过 `skill_read` 读取「CSV 体检」，取得返回的 `folder`。在 Bot 电脑上运行 `python3 "<folder>/scripts/profile.py" "<CSV 路径>"`，将两个占位部分替换为实际路径，并将路径作为独立参数传入。使用用户提供的 CSV，或在用户要求验证技能时运行自带样例 `<folder>/references/sample.csv`。

根据脚本输出汇报数据行数、列数、空白字段数和行宽异常数。样例应有 3 行数据、2 列、1 个空白字段和 0 行行宽异常。若没有电脑、Python 或输入文件，说明原因。
