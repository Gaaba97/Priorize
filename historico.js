// Tela do histórico: estatísticas, dicas e tudo o que passou pela lista.
import { el, button } from "./tela.js?v=5";
import { RESULTS, resultOf, delayOf, isOverdue, formatDelay, formatDue, formatDay, formatMoment } from "./prazos.js?v=5";
import { goalName } from "./dados.js?v=5";
import { PERIODS, analyze, goalActivity, whenOf } from "./estatisticas.js?v=5";

const KINDS = [
  { id: "all", label: "Tudo" },
  { id: "task", label: "Do dia" },
  { id: "goal", label: "Longo prazo" }
];
const LIST_FILTERS = [
  { id: "all", label: "Todas" },
  ...Object.entries(RESULTS).map(([id, { label }]) => ({ id, label })),
  { id: "open", label: "Em aberto" }
];
const OUTCOMES = ["onTime", "late", "missed"];
const PAGE = 50;

const filters = { period: "28", kind: "all", result: "all", limit: PAGE };

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const icon = result => {
  const node = el("span", `result-icon ${result}`, RESULTS[result]?.icon ?? "…");
  node.setAttribute("aria-hidden", "true");
  return node;
};

export function renderHistory(container, state, actions) {
  const focusedKey = container.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const update = changes => {
    Object.assign(filters, { limit: PAGE }, changes);
    renderHistory(container, state, actions);
  };
  const period = PERIODS.find(p => p.id === filters.period);
  const stats = analyze(state.history, { period, kind: filters.kind });

  container.replaceChildren(
    el("div", "filters",
      choice("Período", "period", PERIODS, update),
      choice("Tipo", "kind", KINDS, update)),
    ...pendingNotice(state, actions),
    ...(stats.entries.length ? dashboard(stats, period) : [emptyState(state)]),
    ...longTerm(goalActivity(state, period)),
    list(state, stats, update, actions));

  if (focusedKey) container.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`)?.focus();
}

function choice(label, name, options, update) {
  const group = el("div", "choice", ...options.map(option => {
    const node = button("choice-btn", option.label, "", () => update({ [name]: option.id }));
    node.dataset.key = `${name}-${option.id}`;
    node.setAttribute("aria-pressed", filters[name] === option.id);
    return node;
  }));
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  return group;
}

function pendingNotice(state, actions) {
  const count = [...state.tasks, ...state.goals].filter(i => isOverdue(i)).length;
  if (!count) return [];
  return [el("div", "notice",
    `${plural(count, "item com prazo vencido espera", "itens com prazo vencido esperam")} sua resposta. `,
    button("link-btn", "Responder na lista", "", actions.openList))];
}

const emptyState = state => el("div", "card empty", state.history.length
  ? "Nada foi finalizado neste período."
  : "Seu histórico começa quando você finalizar a primeira tarefa. Defina prazos na lista para ver aqui o que saiu no prazo, o que atrasou e o que não foi feito.");

/* ---------- Estatísticas ---------- */

function dashboard(stats, period) {
  const { totals, delay, change } = stats;
  const done = totals.total - totals.missed;
  const delays = [];
  if (filters.kind !== "goal") delays.push([delay.task, "nas tarefas do dia"]);
  if (filters.kind !== "task") delays.push([delay.goal, "nos objetivos"]);
  const known = delays.filter(([ms]) => ms != null);

  return [
    el("div", "tiles",
      tile("Dentro do prazo", totals.rate == null ? "–" : `${totals.rate}%`,
        totals.rate == null ? "nenhum item com prazo"
          : change == null ? `de ${plural(totals.withDue, "item", "itens")} com prazo`
          : change === 0 ? "igual ao período anterior"
          : `${change > 0 ? "▲" : "▼"} ${plural(Math.abs(change), "ponto", "pontos")} em relação ao período anterior`, "main"),
      tile("Finalizadas", String(done), `de ${totals.total}${totals.noDue ? `, ${totals.noDue} sem prazo` : ""}`),
      tile("Atraso médio", known.length ? formatDelay(known[0][0]) : "–",
        !known.length ? "nenhum atraso"
          : known[1] ? `${known[0][1]}; ${formatDelay(known[1][0])} ${known[1][1]}` : known[0][1]),
      tile("Adiamentos", String(stats.postponed), "vezes em que o prazo venceu e foi trocado")),
    el("div", "cards",
      el("section", "card wide", el("h3", "", "Resultado dos prazos"), ...resultBar(totals)),
      el("section", "card wide", el("h3", "", "Onde melhorar"),
        el("ul", "tips", ...stats.tips.map(tip => el("li", "", el("strong", "", tip.title), el("p", "", tip.text))))),
      timeline(stats.timeline, period),
      breakdown(stats))
  ];
}

const tile = (label, value, detail, extra = "") => el("div", `tile ${extra}`,
  el("div", "tile-label", label), el("div", "tile-value", value), el("div", "tile-detail", detail));

const legend = () => el("div", "legend", ...OUTCOMES.map(r => el("span", "legend-item", icon(r), RESULTS[r].label)));
const share = (n, total) => Math.round(n / total * 100);

function resultBar(totals) {
  if (!totals.withDue) return [el("p", "muted", "Nenhum item com prazo neste período.")];
  const parts = OUTCOMES.filter(r => totals[r]);
  const bar = el("div", "result-bar", ...parts.map(r => {
    const percent = share(totals[r], totals.withDue);
    const part = el("div", `part ${r}`, percent >= 9 ? `${percent}%` : "");
    part.style.flexGrow = totals[r];
    part.title = `${RESULTS[r].label}: ${totals[r]} (${percent}%)`;
    return part;
  }));
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", parts.map(r => `${RESULTS[r].label}: ${totals[r]}`).join("; "));
  return [bar, el("div", "legend", ...OUTCOMES.map(r =>
    el("span", "legend-item", icon(r), `${RESULTS[r].label}: `, el("strong", "", String(totals[r])))))];
}

function timeline(points, period) {
  const max = Math.max(1, ...points.map(p => p.withDue));
  const describe = p => `${p.title}: ${OUTCOMES.map(r => `${RESULTS[r].label.toLowerCase()} ${p[r]}`).join(", ")}`;
  const columns = points.map((p, i) => {
    const stack = el("div", "stack", ...[...OUTCOMES].reverse().filter(r => p[r]).map(r => {
      const part = el("div", `part ${r}`);
      part.style.flexGrow = p[r];
      return part;
    }));
    stack.style.height = `${p.withDue / max * 100}%`;
    const tip = el("div", "chart-tip", el("strong", "", p.title),
      ...OUTCOMES.map(r => el("span", "", icon(r), `${RESULTS[r].label}: ${p[r]}`)));
    const side = i < points.length / 3 ? "start" : i >= points.length * 2 / 3 ? "end" : "";
    const column = el("div", `chart-column ${side}`,
      el("div", "plot", el("span", "cap", p.withDue ? String(p.withDue) : ""), stack),
      el("div", "chart-label", p.label), tip);
    column.tabIndex = 0;
    column.setAttribute("role", "img");
    column.setAttribute("aria-label", describe(p));
    return column;
  });

  const unit = period.step === 1 ? "por dia" : period.step === 7 ? "por semana" : "por mês";
  const head = el("tr", "", ...["Período", ...OUTCOMES.map(r => RESULTS[r].label)].map(t => el("th", "", t)));
  const table = el("table", "", el("thead", "", head),
    el("tbody", "", ...points.map(p => el("tr", "", el("td", "", p.title), ...OUTCOMES.map(r => el("td", "", String(p[r])))))));
  return el("section", "card", el("h3", "", `Evolução ${unit}`),
    legend(),
    el("div", points.length > 8 ? "chart dense" : "chart", ...columns),
    el("details", "", el("summary", "", "Ver em tabela"), table));
}

function breakdown(stats) {
  const groups = [
    ["Horário do prazo", stats.byDayPart],
    ["Dia da semana", stats.byWeekday],
    ["Prioridade", stats.byFocus],
    ["Tarefas no mesmo dia", stats.byLoad]
  ].filter(([, rows]) => rows.length);
  return el("section", "card", el("h3", "", "Prazos cumpridos por situação"),
    ...(groups.length ? groups.map(([title, rows]) => el("div", "breakdown", el("h4", "", title), ...rows.map(row => {
      const bar = el("div", "mini-bar", ...OUTCOMES.filter(r => row[r]).map(r => {
        const part = el("div", `part ${r}`);
        part.style.flexGrow = row[r];
        return part;
      }));
      const node = el("div", "breakdown-row", el("span", "", row.label), bar,
        el("span", "breakdown-value", el("strong", "", `${row.rate}%`), ` de ${row.withDue}`));
      node.title = OUTCOMES.map(r => `${RESULTS[r].label}: ${row[r]}`).join("\n");
      return node;
    }))) : [el("p", "muted", "Aparece quando houver itens com prazo.")]));
}

/* ---------- Longo prazo ---------- */

function longTerm({ total, linked, share, goals }) {
  if (!goals.length && !linked) return [];
  const summary = !total ? "Nenhuma tarefa do dia foi concluída neste período."
    : !linked ? "Nenhuma tarefa concluída neste período veio de um objetivo. Use “Fazer hoje” em um subobjetivo para levá-lo ao seu dia."
    : `${linked} de ${plural(total, "tarefa concluída", "tarefas concluídas")} neste período ${linked === 1 ? "veio" : "vieram"} de objetivos (${share}%).`;
  return [el("section", "card long-term", el("h3", "", "Seu dia e o longo prazo"), el("p", "", summary),
    ...goals.map(goal => el("div", "goal-row",
      el("div", "goal-row-name", goal.text.trim() || "Objetivo sem nome"),
      el("div", goal.stalled ? "goal-row-state stalled" : "goal-row-state", goalState(goal)),
      el("div", "goal-row-value", el("strong", "", `${goal.percent}%`), ` · ${plural(goal.tasks, "tarefa", "tarefas")}`))))];
}

function goalState({ planned, stalled, lastMove, idleDays }) {
  if (planned) return "Tem tarefa na lista do dia";
  if (stalled) return `Parado há ${idleDays} dias`;
  return lastMove ? `Último avanço: ${formatDay(lastMove)}` : "Ainda sem avanço";
}

/* ---------- Lista ---------- */

function list(state, stats, update, actions) {
  const open = [
    ...state.tasks.map(item => ({ ...item, kind: "task" })),
    ...state.goals.map(item => ({ ...item, kind: "goal" }))
  ].filter(i => i.text.trim() && (filters.kind === "all" || i.kind === filters.kind));
  const closed = [...stats.entries].sort((a, b) => whenOf(b) - whenOf(a));
  const rows = filters.result === "open" ? open
    : filters.result === "all" ? [...open, ...closed]
    : closed.filter(e => resultOf(e) === filters.result);
  const isOpen = new Set(open.map(i => i.id));

  const section = el("section", "card entries", el("h3", "", "Tudo o que foi digitado"),
    choice("Resultado", "result", LIST_FILTERS, update));
  if (!rows.length) section.append(el("p", "muted", "Nada por aqui com esses filtros."));
  else section.append(el("div", "entry-list",
    ...rows.slice(0, filters.limit).map(item => entryRow(item, isOpen.has(item.id), actions, state))));
  if (rows.length > filters.limit) section.append(
    button("link-btn", `Mostrar mais (${rows.length - filters.limit})`, "", () => update({ limit: filters.limit + PAGE })));
  return section;
}

function entryRow(item, open, actions, state) {
  const result = open ? "open" : resultOf(item);
  const withTime = item.kind === "task";
  const details = [item.kind === "task" ? "Do dia" : "Longo prazo"];
  if (item.link) details.push(`Objetivo: ${goalName(state, item.link)}`);
  if (item.due) details.push(`Prazo: ${formatDue(item.due)}`);
  if (!open && item.doneAt) details.push(`Finalizada: ${formatMoment(item.doneAt, withTime)}`);
  if (result === "late") details.push(`Atraso: ${formatDelay(delayOf(item))}`);
  if (item.postponed) details.push(`Adiada ${plural(item.postponed, "vez", "vezes")}`);
  if (item.subs?.length) details.push(`${item.subs.filter(s => s.done).length} de ${plural(item.subs.length, "subobjetivo", "subobjetivos")}`);

  return el("div", "entry",
    el("div", "entry-result", icon(result), open ? "Em aberto" : RESULTS[result].label),
    el("div", "entry-main", el("div", "entry-text", item.text), el("div", "entry-details", details.join(" · "))),
    el("div", "entry-actions", ...(open ? [] : [
      button("link-btn", "Reabrir", "", () => actions.reopen(item.id)),
      button("link-btn", "Excluir", "", () => actions.remove(item.id))])));
}
