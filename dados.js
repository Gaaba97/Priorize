// Formato e mesclagem dos dados. Não depende da tela nem do Firebase.
//
// Documento tasks/{uid} no Firestore:
//   items:   ["texto", ...]   tarefas do dia, em ordem de prioridade
//   taskIds: ["id", ...]      id de cada tarefa, na mesma ordem de items
//   goals:   [{ id, text, done, doneAt, subs: [{ id, text, done, weight }] }]
//            weight: % do objetivo que o passo representa, ou null para dividir o que sobra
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

// Listas antigas só têm items. O id pela posição é igual em todas as abas.
// goals é null quando o campo não existe no documento.
export function parse(data) {
  const texts = data?.items ?? [];
  const ids = data?.taskIds?.length === texts.length ? data.taskIds : texts.map((_, i) => `antiga-${i}`);
  return {
    tasks: texts.map((text, i) => ({ id: ids[i], text })).filter(t => !isBlank(t)),
    goals: data?.goals ? normalizeGoals(data.goals) : null
  };
}

// Linhas em branco existem só na tela, enquanto a pessoa digita.
export function serialize(state) {
  const tasks = state.tasks.filter(t => !isBlank(t));
  return {
    items: tasks.map(t => t.text),
    taskIds: tasks.map(t => t.id),
    goals: state.goals
      .map(g => ({
        id: g.id, text: g.text, done: !!g.done, doneAt: g.doneAt ?? null,
        subs: filledSubs(g).map(s => ({ id: s.id, text: s.text, done: !!s.done, weight: s.weight ?? null }))
      }))
      .filter(g => !isBlank(g) || g.subs.length)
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

export const merge = (base, local, remote) => ({
  tasks: mergeList(base.tasks, local.tasks, remote.tasks),
  goals: mergeList(base.goals, local.goals, remote.goals)
});
