@AGENTS.md

# Claude Code 전용

위 `AGENTS.md`를 그대로 따른다. 여기에는 Claude Code 도구에만 해당하는 내용만 적는다.

- 구현자와 리뷰어는 `Agent` 도구로 띄운다. `subagent_type: "fork"`는 대화 맥락을 물려받으므로 리뷰어로 쓰지 않는다.
- 구현자와 리뷰어는 `SendMessage`로 직접 통신한다. 먼저 띄운 쪽에 상대의 이름이나 ID를 알려준다. 직접 통신이 되지 않으면 main thread가 내용을 고치지 않고 그대로 전달한다.
- 재리뷰는 새로 띄우지 말고 `SendMessage`로 같은 리뷰어에게 이어서 요청한다. 구현 규칙에서 새 리뷰어를 쓰라고 한 경우는 예외다.
- 병렬 구현자는 `isolation: "worktree"`로 띄운다. 이 옵션이 실패하면 main thread가 `git worktree add .worktrees/<task>`로 만들고 경로를 알려준다. 커밋하지 않은 변경은 worktree에 들어가지 않으므로, 선행 task가 커밋된 뒤에 시작한다.
- 서로 독립된 subagent는 한 메시지에서 함께 띄운다. 끝나면 알림이 오므로 상태를 반복해서 확인하지 않는다.
- subagent의 보고는 사용자에게 보이지 않는다. main thread가 핵심을 정리해 전한다.
