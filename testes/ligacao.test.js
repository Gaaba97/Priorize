// Tarefas do dia ligadas a subobjetivos. Rodar na raiz do repositório: node --test
import test from "node:test";
import assert from "node:assert/strict";
import { parse, serialize, merge, toEntry, fromEntry, progress, openTaskOf, goalName, completeLinked, reopenLinked } from "../dados.js";
import { goalActivity, PERIODS } from "../estatisticas.js";

const at = text => new Date(text).getTime();
const NOW = at("2026-12-24T12:00");
const link = { goalId: "g", subId: "s1", goal: "Lançar o site", marked: false };
const item = (id, extra = {}) => ({ id, text: id, due: null, createdAt: 1, postponed: 0, ...extra });
const start = () => ({
  tasks: [item("t", { link })],
  goals: [item("g", { text: "Lançar o site", subs: [
    { id: "s1", text: "textos", done: false, weight: 30 }, { id: "s2", text: "fotos", done: false, weight: null }] })],
  history: []
});
const close = (state, doneAt, together) => {
  const entry = toEntry(state.tasks.shift(), "task", 1, doneAt);
  state.history.push(entry);
  return completeLinked(state, entry, together);
};
const reopen = state => {
  const entry = state.history.pop();
  const result = reopenLinked(state, entry);
  state.tasks.push(fromEntry(entry));
  return result;
};

test("concluir a tarefa avança o objetivo, e reabrir volta os dois lados", () => {
  const state = start();
  assert.equal(openTaskOf(state, "s1").id, "t");
  assert.equal(progress(close(state, NOW)).percent, 30);
  assert.equal(openTaskOf(state, "s1"), undefined);
  assert.equal(reopen(state), true);
  assert.deepEqual(state, start());
});

test("tarefa não finalizada não mexe no objetivo", () => {
  const state = start();
  assert.equal(close(state, null), null);
  assert.equal(progress(state.goals[0]).percent, 0);
  assert.equal(reopen(state), false);
});

test("reabrir não desmarca o que a tarefa não marcou", () => {
  const state = start();
  state.goals[0].subs[0].done = true;
  assert.equal(close(state, NOW), null);
  assert.equal(reopen(state), false);
  assert.equal(state.goals[0].subs[0].done, true);
  close(state, NOW, true); // marcado no objetivo e concluído pelo aviso
  assert.equal(reopen(state), true);
});

test("objetivo ou subobjetivo que não existe mais não quebra", () => {
  const state = start();
  state.goals = [];
  assert.equal(close(state, NOW), null);
  assert.equal(goalName(state, state.history[0].link), "Lançar o site");
});

test("gravar e ler mantém a ligação, sem undefined", () => {
  const state = start();
  assert.deepEqual(parse(serialize(state)), state);
  close(state, NOW);
  const saved = serialize(state);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);
  assert.deepEqual(parse(saved), state);
  // A versão anterior do site regrava tudo, menos links.
  assert.equal(parse({ ...saved, history: saved.history.map(({ link, ...e }) => e) }).history[0].link.goalId, "g");
});

test("concluir em uma aba e editar o objetivo em outra junta as duas mudanças", () => {
  const [base, here, there] = [start(), start(), start()];
  close(here, NOW);
  there.goals[0].text = "Site novo";
  there.goals[0].subs[1].done = true;
  for (const merged of [merge(base, here, there), merge(base, there, here)]) {
    assert.equal(merged.goals[0].text, "Site novo");
    assert.equal(progress(merged.goals[0]).percent, 100);
    assert.equal(merged.tasks.length, 0);
  }
  const undone = structuredClone(here);
  reopen(undone);
  const saved = serialize(merge(here, undone, here));
  assert.equal("doneAt" in saved.goals[0].subs[0], false);
  assert.equal(saved.goals[0].subs[0].done, false);
});

test("mostra a parte do dia que foi para objetivos e quais estão parados", () => {
  const state = start();
  state.goals.push(item("velho", { createdAt: at("2026-12-10T10:00"), subs: [] }));
  close(state, NOW);
  state.history.push(toEntry(item("x"), "task", 1, NOW), toEntry(item("y"), "task", 1, null));
  const a = goalActivity(state, PERIODS[0], NOW);
  assert.deepEqual([a.linked, a.total, a.share], [1, 2, 50]);
  assert.deepEqual(a.goals.map(g => [g.tasks, g.stalled, g.idleDays]), [[1, false, 0], [0, true, 14]]);
});
