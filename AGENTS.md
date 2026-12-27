# 仓库协作规则

## 游玩交接与持续研究

- 每次新会话先读 `docs/mechanics/README.md`、`docs/strategy/README.md`、`docs/strategy/experiments.md` 和已有的两份 `live.md`。先核实游戏和自动进程的状态，再决定是否启动。不要创建第二个实例。
- 一旦发现或校正游戏机制，立即更新 `docs/mechanics/`。策略、验证结果、失败经验和后续实验随工作进展更新到 `docs/strategy/`。每项任务的文档和代码一同提交并推送。
- 正式游玩使用本机 CDP，不用 OCR 或系统键鼠。不得抢占焦点，不得阻止用户切回游戏。用户接管时停止操作。不要上传游戏文件、个人存档、调试连接信息或原始运行日志。

## 每项任务完成后自动提交并推送

- 除非用户明确另有要求，每完成一项有文件改动的独立任务，默认立即执行 `git commit` 和 `git push`，无需再次确认。不要积攒多项任务一起提交。
- 提交前执行与任务相关的检查，核对差异，只提交本次任务的改动。没有改动时不创建空提交。
- 推送到当前分支的上游。新分支首次推送时使用 `git push -u origin HEAD`。推送后确认本地和远端提交一致。

## 严格保持单线历史

- 所有分支都禁止产生或推送合并提交（merge commit）。整合其他分支的改动只能使用 `git rebase`，禁止使用 `git merge`。
- 同步远端时使用 `git pull --rebase` 或 `git fetch` 后执行 `git rebase`。如果推送因远端领先而被拒绝，先变基到最新上游，重新检查后再推送。遇到无法安全解决的冲突时，停止并报告，禁止强推覆盖他人的提交。
- GitHub 拉取请求只能使用 **Rebase and merge**。禁止使用 **Create a merge commit** 或 **Squash and merge**。
