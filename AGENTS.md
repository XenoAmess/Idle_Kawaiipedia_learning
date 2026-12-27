# 仓库协作规则

## 每项任务完成后自动提交并推送

- 除非用户明确另有要求，每完成一项有文件改动的独立任务，默认立即执行 `git commit` 和 `git push`，无需再次确认。不要积攒多项任务一起提交。
- 提交前执行与任务相关的检查，核对差异，只提交本次任务的改动。没有改动时不创建空提交。
- 推送到当前分支的上游。新分支首次推送时使用 `git push -u origin HEAD`。推送后确认本地和远端提交一致。

## 严格保持单线历史

- 所有分支都禁止产生或推送合并提交（merge commit）。整合其他分支的改动只能使用 `git rebase`，禁止使用 `git merge`。
- 同步远端时使用 `git pull --rebase` 或 `git fetch` 后执行 `git rebase`。如果推送因远端领先而被拒绝，先变基到最新上游，重新检查后再推送。遇到无法安全解决的冲突时，停止并报告，禁止强推覆盖他人的提交。
- GitHub 拉取请求只能使用 **Rebase and merge**。禁止使用 **Create a merge commit** 或 **Squash and merge**。
