// Regras de prazo. Não depende da tela nem do Firebase.
//
// due é uma data local em texto: "2026-12-24T14:00" nas tarefas do dia e
// "2026-12-24" nos objetivos. O objetivo vence no fim do dia, e a tarefa, no
// fim do minuto.

const pad = n => String(n).padStart(2, "0");
const DAY = 86400000;

export const toDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const toDateTime = d => `${toDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const hasTime = due => due.includes("T");
export const deadline = due => new Date(hasTime(due) ? `${due}:59.999` : `${due}T23:59:59.999`).getTime();
export const isOverdue = (item, now = Date.now()) =>
  !!item.due && item.text.trim() !== "" && now > deadline(item.due);

// Um horário que já passou hoje vale para amanhã.
export function nextTime(time, now = new Date()) {
  const today = `${toDate(now)}T${time}`;
  if (deadline(today) > now.getTime()) return today;
  return `${toDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))}T${time}`;
}

// Dias de calendário entre duas datas, sem erro por horário de verão.
const dayNumber = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
export const daysBetween = (from, to) => dayNumber(new Date(to)) - dayNumber(new Date(from));

export const RESULTS = {
  onTime: { label: "No prazo", icon: "✔" },
  late: { label: "Fora do prazo", icon: "!" },
  missed: { label: "Não finalizada", icon: "✕" },
  noDue: { label: "Sem prazo", icon: "–" }
};

export function resultOf(entry) {
  if (entry.doneAt == null) return "missed";
  if (!entry.due) return "noDue";
  return entry.doneAt <= deadline(entry.due) ? "onTime" : "late";
}

// Atraso em milissegundos. Nos objetivos, conta dias inteiros.
export function delayOf(entry) {
  if (resultOf(entry) !== "late") return 0;
  return hasTime(entry.due)
    ? entry.doneAt - new Date(entry.due).getTime()
    : daysBetween(deadline(entry.due), entry.doneAt) * DAY;
}

/* ---------- Textos ---------- */

export function formatDelay(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) {
    const rest = minutes % 60;
    return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
  }
  const days = Math.round(ms / DAY * 10) / 10;
  return `${days.toLocaleString("pt-BR")} dias`;
}

export function formatDay(ms, now = Date.now()) {
  const days = daysBetween(now, ms);
  if (days === 0) return "hoje";
  if (days === 1) return "amanhã";
  if (days === -1) return "ontem";
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", ...(sameYear ? {} : { year: "numeric" }) });
}

export const formatMoment = (ms, withTime, now) => withTime
  ? `${formatDay(ms, now)}, ${new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
  : formatDay(ms, now);

export const formatDue = (due, now) => formatMoment(deadline(due), hasTime(due), now);

export function dueHint(due, now = Date.now()) {
  if (!due) return "";
  if (now > deadline(due)) return `venceu ${formatDue(due, now)}`;
  if (hasTime(due)) return formatDay(deadline(due), now);
  const days = daysBetween(now, deadline(due));
  return days === 0 ? "é hoje" : days === 1 ? "falta 1 dia" : `faltam ${days} dias`;
}
