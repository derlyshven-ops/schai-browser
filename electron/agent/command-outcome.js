'use strict';

// Transport success is distinct from command exit and from service health.
function commandIssue(tool, result) {
  if (!result) return '';
  let code;
  switch (tool) {
    case 'ssh_exec': code = result.code; break;
    case 'run_terminal':
      // Successful execFile calls and control actions omit exitCode.
      if (!Object.hasOwn(result, 'exitCode')) return '';
      code = result.exitCode;
      break;
    case 'exec_command':
    case 'write_stdin':
      if (result.running !== false) return '';
      code = result.exit_code;
      break;
    default: return '';
  }
  if (code === 0 || code === '0') return '';
  return code == null ? 'Команда завершилась без кода выхода' : 'Код завершения команды ' + code;
}

const serviceGuidance = 'При проверке служб отличай запущенный процесс от успешной операции. Проверь свежие события и фактический маршрут службы (прокси, шлюз, контейнер). Прямой запрос может идти другим путём. Используй только разрешённые проверки без изменений, вывода секретов, отправки сообщений или вмешательства в обработку событий. Сначала укажи по каждой службе, что работает, с каким доказательством и что осталось неизвестным.';

function needsDiagnosticReview(answer) {
  return /не (?:подтвержден|подтверждён|установлен|удалось|проверен|ясно|могу подтвердить)|неизвестно|тайм[- ]?аут|timed? out|unverified|unable to verify|could not (?:verify|confirm)/iu.test(answer)
    && !/отказано|нет (?:прав|доступа)|запрещ|разрешени|требуется вход|permission denied|not authorized/iu.test(answer);
}

// Some providers resolve a request with a failed status rather than throwing.
function resultIssue(tool, result) {
  if (!result || typeof result !== 'object') return '';
  const issue = commandIssue(tool, result);
  if (issue) return issue;
  if (result.ok === false || result.success === false || result.isError === true ||
      (result.error && result.ok !== true && result.success !== true)) {
    return 'Инструмент сообщил о неудаче';
  }
  return '';
}

module.exports = { resultIssue, commandIssue, serviceGuidance, needsDiagnosticReview };
