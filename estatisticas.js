// Contas do histórico. Não depende da tela nem do Firebase.
import { progress, openTaskOf, filledSubs, isBlank } from "./dados.js?v=5";
import { resultOf, delayOf, deadline, hasTime, daysBetween, formatDelay } from "./prazos.js?v=5";

export const PERIODS = [
  { id: "7", label: "7 dias", days: 7, step: 1 },
  { id: "28", label: "28 dias", days: 28, step: 7 },
  { id: "84", label: "12 semanas", days: 84, step: 7 },
  { id: "all", label: "Tudo" }
];

const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const ON_WEEKDAY = ["Aos domingos", "Às segundas", "Às terças", "Às quartas", "Às quintas", "Às sextas", "Aos sábados"];
const DAY_PARTS = ["Manhã", "Tarde", "Noite"];
const ON_DAY_PART = ["De manhã", "À tarde", "À noite"];

export const whenOf = entry => entry.doneAt ?? deadline(entry.due);
const average = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
const startOfDay = (now, offset) => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
};

export function count(entries) {
  const c = { onTime: 0, late: 0, missed: 0, noDue: 0 };
  for (const entry of entries) c[resultOf(entry)]++;
  c.total = entries.length;
  c.withDue = c.onTime + c.late + c.missed;
  c.rate = c.withDue ? Math.round(c.onTime / c.withDue * 100) : null;
  return c;
}

export const inPeriod = (entries, period, now = Date.now()) => period.days
  ? entries.filter(e => whenOf(e) >= startOfDay(now, 1 - period.days))
  : entries;

function buckets(entries, period, now) {
  const today = new Date(now);
  const bounds = [];
  const short = ms => new Date(ms).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  if (period.days) {
    for (let offset = 1 - period.days; offset <= 0; offset += period.step) {
      const start = startOfDay(now, offset);
      const label = short(start);
      const title = period.step === 1 ? label : `${label} a ${short(startOfDay(now, offset + period.step - 1))}`;
      bounds.push({ start, end: startOfDay(now, offset + period.step), label, title });
    }
  } else {
    const first = entries.length ? new Date(Math.min(...entries.map(whenOf))) : today;
    const span = (today.getFullYear() - first.getFullYear()) * 12 + today.getMonth() - first.getMonth();
    for (let back = Math.min(11, Math.max(0, span)); back >= 0; back--) {
      const start = new Date(today.getFullYear(), today.getMonth() - back, 1);
      const end = new Date(today.getFullYear(), today.getMonth() - back + 1, 1);
      const month = start.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "");
      bounds.push({ start: start.getTime(), end: end.getTime(), label: month, title: `${month} de ${start.getFullYear()}` });
    }
  }
  return bounds.map(b => ({ ...b, ...count(entries.filter(e => whenOf(e) >= b.start && whenOf(e) < b.end)) }));
}

function group(entries, names, keyOf) {
  return names
    .map((label, i) => ({ label, index: i, ...count(entries.filter(e => keyOf(e) === i)) }))
    .filter(g => g.withDue);
}

const dayPart = entry => {
  const hour = new Date(entry.due).getHours();
  return hour >= 5 && hour < 12 ? 0 : hour >= 12 && hour < 18 ? 1 : 2;
};

export function analyze(history, { period, kind = "all" }, now = Date.now()) {
  const ofKind = history.filter(e => kind === "all" || e.kind === kind);
  const entries = inPeriod(ofKind, period, now);
  const withDue = entries.filter(e => e.due);
  const daily = withDue.filter(e => hasTime(e.due));
  const totals = count(entries);

  let change = null;
  if (period.days) {
    const [from, to] = [startOfDay(now, 1 - 2 * period.days), startOfDay(now, 1 - period.days)];
    const before = count(ofKind.filter(e => whenOf(e) >= from && whenOf(e) < to));
    if (before.withDue && totals.withDue) change = totals.rate - before.rate;
  }

  const late = withDue.filter(e => resultOf(e) === "late");
  const perDay = new Map();
  for (const e of daily) {
    const day = e.due.slice(0, 10);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }

  const stats = {
    entries, totals, change,
    delay: {
      task: average(late.filter(e => e.kind === "task").map(delayOf)),
      goal: average(late.filter(e => e.kind === "goal").map(delayOf))
    },
    postponed: entries.reduce((sum, e) => sum + (e.postponed ?? 0), 0),
    postponedOften: entries.filter(e => e.postponed >= 2).length,
    timeline: buckets(entries, period, now),
    byDayPart: group(daily, DAY_PARTS, dayPart),
    byWeekday: group(daily, WEEKDAYS, e => new Date(e.due).getDay()),
    byFocus: group(withDue.filter(e => e.rank), ["Nas 3 em foco", "Fora do foco"], e => (e.rank <= 3 ? 0 : 1)),
    byLoad: group(daily, ["Até 5 tarefas", "6 ou mais"], e => (perDay.get(e.due.slice(0, 10)) <= 5 ? 0 : 1))
  };
  return { ...stats, tips: tips(stats) };
}

/* ---------- Longo prazo ---------- */

export const STALLED_DAYS = 7;

// Quanto do que foi concluído no período veio de objetivos, e como anda cada um.
export function goalActivity(state, period, now = Date.now()) {
  const done = state.history.filter(e => e.kind === "task" && e.doneAt != null);
  const recent = inPeriod(done, period, now);
  const goals = state.goals.filter(g => !isBlank(g) || filledSubs(g).length).map(goal => {
    const steps = done.filter(e => e.link?.goalId === goal.id);
    const moves = [...goal.subs.filter(s => s.done && s.doneAt), ...steps].map(i => i.doneAt);
    const lastMove = moves.length ? Math.max(...moves) : null;
    const since = lastMove ?? goal.createdAt;
    const idleDays = since == null ? null : Math.max(0, daysBetween(since, now));
    const planned = goal.subs.some(s => openTaskOf(state, s.id));
    return {
      id: goal.id, text: goal.text, percent: progress(goal).percent,
      tasks: inPeriod(steps, period, now).length, lastMove, idleDays, planned,
      stalled: !planned && idleDays != null && idleDays >= STALLED_DAYS
    };
  });
  const linked = recent.filter(e => e.link).length;
  return { total: recent.length, linked, goals,
    share: recent.length ? Math.round(linked / recent.length * 100) : null };
}

/* ---------- Dicas ---------- */

export const MIN_FOR_TIPS = 5;
const MIN_GROUP = 4;  // menos que isso é acaso, não padrão
const GAP = 15;       // diferença mínima, em pontos percentuais

function weakSpot(groups, overall) {
  const solid = groups.filter(g => g.withDue >= MIN_GROUP).sort((a, b) => a.rate - b.rate);
  const [worst, best] = [solid[0], solid.at(-1)];
  return solid.length > 1 && best.rate - worst.rate >= GAP && worst.rate < overall ? { worst, best } : null;
}

const lowerFirst = text => text[0].toLowerCase() + text.slice(1);

function tips({ totals, delay, postponedOften, byDayPart, byWeekday, byFocus, byLoad }) {
  if (totals.withDue < MIN_FOR_TIPS) {
    const missing = MIN_FOR_TIPS - totals.withDue;
    return [{
      title: "Ainda há poucos dados",
      text: `Finalize mais ${missing} ${missing === 1 ? "item" : "itens"} com prazo neste período para receber dicas.`
    }];
  }
  const list = [];
  const share = n => Math.round(n / totals.withDue * 100);

  const load = weakSpot(byLoad, totals.rate);
  if (load?.worst.index === 1) list.push({
    title: "Dias cheios rendem menos",
    text: `Com 6 ou mais tarefas no dia, você cumpre ${load.worst.rate}% dos prazos. Com até 5, cumpre ${load.best.rate}%. Tente ficar em 5.`
  });

  const part = weakSpot(byDayPart, totals.rate);
  if (part) list.push({
    title: `${ON_DAY_PART[part.worst.index]} você cumpre menos prazos`,
    text: `São ${part.worst.rate}%, contra ${part.best.rate}% ${lowerFirst(ON_DAY_PART[part.best.index])}. Leve para lá o que for mais importante.`
  });

  if (share(totals.missed) >= 25) list.push({
    title: `${share(totals.missed)}% não foram finalizadas`,
    text: "Planeje menos itens de cada vez, ou divida os maiores em passos que caibam no prazo."
  });

  if (share(totals.late) >= 20) {
    const [ms, what] = delay.task != null ? [delay.task, "nas tarefas do dia"] : [delay.goal, "nos objetivos"];
    list.push({
      title: "Dê mais folga aos prazos",
      text: `Quando você atrasa, a média é de ${formatDelay(ms)} ${what}. Some esse tempo ao definir os próximos prazos.`
    });
  }

  const weekday = weakSpot(byWeekday, totals.rate);
  if (weekday) list.push({
    title: `${ON_WEEKDAY[weekday.worst.index]} os prazos escapam mais`,
    text: `Você cumpre ${weekday.worst.rate}%, contra ${weekday.best.rate}% ${lowerFirst(ON_WEEKDAY[weekday.best.index])}. Planeje um dia mais leve.`
  });

  const focus = weakSpot(byFocus, totals.rate);
  if (focus?.worst.index === 0) list.push({
    title: "O foco não está protegendo as prioridades",
    text: `As 3 primeiras cumprem ${focus.worst.rate}% dos prazos, e as demais, ${focus.best.rate}%. Comece o dia pela número 1.`
  });
  if (focus?.worst.index === 1) list.push({
    title: "O foco funciona para você",
    text: `As 3 primeiras cumprem ${focus.best.rate}% dos prazos, e as demais, ${focus.worst.rate}%. O que não pode atrasar deve subir na lista.`
  });

  if (postponedOften) list.push({
    title: postponedOften === 1 ? "1 item foi adiado 2 vezes ou mais" : `${postponedOften} itens foram adiados 2 vezes ou mais`,
    text: "Antes de adiar de novo, divida em um passo menor ou decida que não vai fazer."
  });

  if (totals.noDue / totals.total >= 0.3) list.push({
    title: "Muitos itens sem prazo",
    text: `${totals.noDue} de ${totals.total} não tinham prazo e ficam fora da taxa. Com prazo, as dicas ficam mais certeiras.`
  });

  if (totals.rate >= 85) list.unshift({
    title: "Ótimo ritmo",
    text: `Você cumpriu ${totals.rate}% dos prazos. Mantenha a quantidade atual de tarefas por dia.`
  });
  if (!list.length) list.push({
    title: "Nenhum ponto fraco claro",
    text: "Seus resultados estão parecidos entre horários e dias. Continue registrando para as dicas ficarem mais precisas."
  });
  return list.slice(0, 4);
}
