// Formato e mesclagem dos dados. Não depende da tela nem do Firebase.
//
// Documento tasks/{uid} no Firestore:
//   items:   ["texto", ...]   tarefas do dia, em ordem de prioridade
//   taskIds: ["id", ...]      id de cada tarefa, na mesma ordem de items
//   goals:   [{ id, text, subs: [{ id, text, done, weight, doneAt? }] }]
//            weight: % do objetivo que o passo representa, ou null para dividir o que sobra
//   dates:   [{ id, due, createdAt, postponed }]  prazos de tarefas e objetivos (ver prazos.js).
//            Ficam fora de goals porque a versão anterior do site regrava goals sem eles
//   links:   [{ id, goalId, subId, goal, marked }]  tarefas (abertas ou no histórico) criadas a
//            partir de um subobjetivo. goal: nome do objetivo, para quando ele não existir
//            mais; marked: a conclusão da tarefa marcou o subobjetivo. Ficam fora de history
//            porque a versão anterior do site regrava history sem elas
//   history: [{ id, kind, text, createdAt, due, postponed, doneAt, rank, subs? }]
//            o que saiu da lista. kind: "task" ou "goal"; doneAt: null se não foi
//            finalizado; rank: a posição em que estava
//   rev:     número que cresce a cada gravação

export const newId = () => crypto.randomUUID();
export const isBlank = item => item.text.trim() === "";
export const filledSubs = goal => goal.subs.filter(s => !isBlank(s));

export function progress(goal) {
  const subs = filledSubs(goal);
  const { shares, total } = weights(goal);
  const done = subs.filter(s => s.done);
  const sum = done.reduce((acc, s) => acc + shares.get(s.id), 0);
  return {
    done: done.length,
    total: subs.length,
    percent: Math.round(sum / Math.max(100, total) * 100)
  };
}

// Quanto cada subobjetivo representa. Os que não têm % definido dividem
// igualmente o que falta para 100.
export function weights(goal) {
  const subs = filledSubs(goal);
  const free = subs.filter(s => s.weight == null);
  const defined = subs.reduce((acc, s) => acc + (s.weight ?? 0), 0);
  const each = free.length ? Math.max(0, 100 - defined) / free.length : 0;
  return {
    shares: new Map(subs.map(s => [s.id, s.weight ?? each])),
    total: free.length ? Math.max(100, defined) : defined
  };
}

export const normalizeGoals = goals => goals.map(g => ({
  ...g, subs: g.subs.map(s => ({ ...s, weight: s.weight ?? null }))
}));

const DATES = { due: null, createdAt: null, postponed: 0 };

export const toEntry = (item, kind, rank, doneAt) => ({
  id: item.id, kind, text: item.text,
  createdAt: item.createdAt ?? null, due: item.due ?? null, postponed: item.postponed ?? 0,
  doneAt, rank,
  ...(kind === "goal" ? { subs: filledSubs(item) } : {}),
  ...(item.link ? { link: item.link } : {})
});

export const fromEntry = ({ id, text, createdAt, due, postponed, subs, link }) => ({
  id, text, createdAt, due, postponed, ...(subs ? { subs } : {}), ...(link ? { link } : {})
});

/* ---------- Tarefas ligadas a subobjetivos ---------- */

export const openTaskOf = (state, subId) =>
  state.tasks.find(t => t.link?.subId === subId && !isBlank(t));

export function goalName(state, link) {
  const goal = [...state.goals, ...state.history].find(g => g.id === link.goalId);
  return goal?.text.trim() || link.goal || "Objetivo sem nome";
}

export function setSubDone(sub, done, doneAt = Date.now()) {
  sub.done = done;
  if (done) sub.doneAt = doneAt;
  else delete sub.doneAt;
}

const linkedSub = (state, link) => {
  const goal = state.goals.find(g => g.id === link.goalId);
  return { goal, sub: goal?.subs.find(s => s.id === link.subId) };
};

// Concluir a tarefa marca o subobjetivo. Devolve o objetivo que avançou, ou null.
// together: o subobjetivo acabou de ser marcado, e a tarefa veio junto.
export function completeLinked(state, entry, together = false) {
  if (!entry.link || entry.doneAt == null) return null;
  const { goal, sub } = linkedSub(state, entry.link);
  const marks = !!sub && !sub.done;
  entry.link = { ...entry.link, goal: goalName(state, entry.link), marked: marks || (together && !!sub) };
  if (!marks) return null;
  setSubDone(sub, true, entry.doneAt);
  return goal;
}

// Reabrir a tarefa reabre o subobjetivo que ela marcou. entry já saiu do histórico.
export function reopenLinked(state, entry) {
  if (!entry.link?.marked) return false;
  const { subId } = entry.link;
  const { sub } = linkedSub(state, entry.link);
  entry.link = { ...entry.link, marked: false };
  const another = state.history.some(e => e.link?.marked && e.link.subId === subId);
  if (!sub?.done || another) return false;
  setSubDone(sub, false);
  return true;
}

/* ---------- Leitura e gravação ---------- */

// Listas antigas só têm items. O id pela posição é igual em todas as abas.
// goals é null quando o campo não existe no documento.
export function parse(data) {
  const texts = data?.items ?? [];
  const ids = data?.taskIds?.length === texts.length ? data.taskIds : texts.map((_, i) => `antiga-${i}`);
  const dates = new Map((data?.dates ?? []).map(({ id, ...rest }) => [id, rest]));
  const links = new Map((data?.links ?? []).map(({ id, ...link }) => [id, link]));
  const withLink = item => links.has(item.id) ? { ...item, link: links.get(item.id) } : item;
  const history = (data?.history ?? []).map(withLink);
  const archived = new Set(history.map(e => e.id));
  const tasks = texts.map((text, i) => withLink({ id: ids[i], text, ...DATES, ...dates.get(ids[i]) }));

  // A versão anterior guardava os objetivos concluídos junto com os abertos.
  const goals = [];
  normalizeGoals(data?.goals ?? []).forEach(({ done, doneAt, ...rest }) => {
    const goal = { ...rest, ...DATES, ...dates.get(rest.id) };
    if (archived.has(goal.id)) return;
    if (done) history.push(toEntry(goal, "goal", null, doneAt ?? 0));
    else goals.push(goal);
  });
  return {
    tasks: tasks.filter(t => !isBlank(t) && !archived.has(t.id)),
    goals: data?.goals ? goals : null,
    history
  };
}

const cleanSubs = item => filledSubs(item)
  .map(s => ({
    id: s.id, text: s.text, done: !!s.done, weight: s.weight ?? null,
    ...(s.done && s.doneAt ? { doneAt: s.doneAt } : {})
  }));

// Linhas em branco existem só na tela, enquanto a pessoa digita.
export function serialize(state) {
  const tasks = state.tasks.filter(t => !isBlank(t));
  const goals = state.goals.filter(g => !isBlank(g) || filledSubs(g).length);
  return {
    items: tasks.map(t => t.text),
    taskIds: tasks.map(t => t.id),
    goals: goals.map(g => ({ id: g.id, text: g.text, subs: cleanSubs(g) })),
    dates: [...tasks, ...goals].map(i => ({
      id: i.id, due: i.due ?? null, createdAt: i.createdAt ?? null, postponed: i.postponed ?? 0
    })),
    links: [...tasks, ...state.history].filter(i => i.link).map(({ id, link }) => ({
      id, goalId: link.goalId, subId: link.subId, goal: link.goal ?? "", marked: !!link.marked
    })),
    history: state.history.map(({ link, ...e }) => ({
      ...toEntry(e, e.kind, e.rank ?? null, e.doneAt ?? null),
      ...(e.subs ? { subs: cleanSubs(e) } : {})
    }))
  };
}

// O Firestore devolve os campos em outra ordem, então a comparação os ordena.
const sorted = (_, value) => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
  : value;
const same = (a, b) => JSON.stringify(a, sorted) === JSON.stringify(b, sorted);

function mergeItem(base, local, remote) {
  const merged = {};
  for (const key of Object.keys({ ...remote, ...local })) {
    merged[key] = key === "subs"
      ? mergeList(base?.subs ?? [], local.subs, remote.subs)
      : (!base || !same(local[key], base[key]) ? local[key] : remote[key]);
  }
  return merged;
}

// Junta o que mudou aqui (local) com o que mudou em outra aba ou aparelho
// (remote), a partir do último estado em comum (base).
function mergeList(base, local, remote) {
  const [B, L, R] = [base, local, remote].map(list => new Map(list.map(i => [i.id, i])));
  const result = new Map();
  for (const id of new Set([...L.keys(), ...R.keys()])) {
    const [b, l, r] = [B.get(id), L.get(id), R.get(id)];
    if (l && r) result.set(id, mergeItem(b, l, r));
    else if (l && (!b || !same(l, b))) result.set(id, l);
    else if (r && !b) result.set(id, r);
  }

  const reorderedHere = !same(
    local.filter(i => B.has(i.id)).map(i => i.id),
    base.filter(i => L.has(i.id)).map(i => i.id)
  );
  const [main, other] = reorderedHere ? [local, remote] : [remote, local];
  const order = main.map(i => i.id);
  other.forEach((item, i) => {
    if (order.includes(item.id)) return;
    const previous = i ? order.indexOf(other[i - 1].id) : -1;
    order.splice(previous + 1, 0, item.id);
  });
  return order.filter(id => result.has(id)).map(id => result.get(id));
}

export function merge(base, local, remote) {
  const history = mergeList(base.history, local.history, remote.history);
  // Se uma aba finalizou e outra editou, vale o que foi finalizado.
  const archived = new Set(history.map(e => e.id));
  const open = key => mergeList(base[key], local[key], remote[key]).filter(i => !archived.has(i.id));
  return { tasks: open("tasks"), goals: open("goals"), history };
}
