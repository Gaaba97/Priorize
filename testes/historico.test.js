// Rodar na raiz do repositório: node --test
import test from "node:test";
import assert from "node:assert/strict";
import { parse, serialize, merge, toEntry, fromEntry } from "../dados.js";
import { nextTime, deadline, isOverdue, resultOf, delayOf, formatDelay, dueHint } from "../prazos.js";
import { analyze, PERIODS } from "../estatisticas.js";

const at = text => new Date(text).getTime();
const NOW = at("2026-12-24T12:00");
const task = (id, extra = {}) => ({ id, text: id, due: null, createdAt: 1, postponed: 0, ...extra });
const entry = (id, due, doneAt, extra = {}) =>
  ({ ...toEntry(task(id, { due }), "task", 1, doneAt && at(doneAt)), ...extra });
const all = PERIODS.find(p => p.id === "all");

test("horário que já passou vale para amanhã", () => {
  const now = new Date("2026-12-31T14:00:30");
  assert.equal(nextTime("14:00", now), "2026-12-31T14:00");
  assert.equal(nextTime("13:59", now), "2027-01-01T13:59");
});

test("tarefa vence no fim do minuto, e objetivo, no fim do dia", () => {
  assert.equal(isOverdue(task("a", { due: "2026-12-24T12:00" }), NOW + 59000), false);
  assert.equal(isOverdue(task("a", { due: "2026-12-24T12:00" }), NOW + 60000), true);
  assert.equal(isOverdue(task("a", { due: "2026-12-24" }), at("2026-12-24T23:59")), false);
  assert.equal(isOverdue(task("a", { due: "2026-12-23" }), NOW), true);
  assert.equal(dueHint("2026-12-25", NOW), "falta 1 dia");
});

test("resultado e atraso", () => {
  assert.equal(resultOf(entry("a", "2026-12-24T10:00", "2026-12-24T10:00:40")), "onTime");
  assert.equal(resultOf(entry("a", null, "2026-12-24T10:00")), "noDue");
  assert.equal(resultOf(entry("a", "2026-12-24T10:00", null)), "missed");
  const late = entry("a", "2026-12-24T10:00", "2026-12-24T11:30");
  assert.equal(formatDelay(delayOf(late)), "1 h 30 min");
  assert.equal(formatDelay(delayOf(entry("g", "2026-12-20", "2026-12-23T12:00"))), "3 dias");
  const answered = { ...late, doneAt: deadline(late.due) };
  assert.equal(resultOf(answered), "onTime");
});

test("dados antigos abrem, e objetivo concluído vai para o histórico", () => {
  const state = parse({
    items: ["x"], taskIds: ["t"],
    goals: [{ id: "g1", text: "aberto", done: false, doneAt: null, subs: [] },
            { id: "g2", text: "feito", done: true, doneAt: 5, subs: [{ id: "s", text: "p", done: true }] }]
  });
  assert.deepEqual(state.goals.map(g => g.id), ["g1"]);
  assert.equal(state.history[0].id, "g2");
  assert.equal(state.history[0].doneAt, 5);
  assert.deepEqual(parse(serialize(state)), state);
});

test("gravar e ler devolve o mesmo, sem undefined", () => {
  const goal = { ...task("g", { due: "2026-12-30" }), subs: [{ id: "s", text: "p", done: true, weight: 40 }] };
  const state = { tasks: [task("t", { due: "2026-12-24T14:00", postponed: 2 })], goals: [goal],
    history: [toEntry({ ...goal, id: "h" }, "goal", 2, 9), entry("e", null, "2026-12-24T10:00")] };
  const saved = serialize(state);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);
  assert.deepEqual(parse(saved), state);
  assert.deepEqual(fromEntry(state.history[0]), { ...goal, id: "h" });
});

test("finalizar em uma aba e editar em outra não duplica", () => {
  const base = { tasks: [task("a"), task("b")], goals: [], history: [] };
  const edited = { ...base, tasks: [task("a", { text: "novo" }), task("b"), task("c")] };
  const closed = { ...base, tasks: [task("b")], history: [toEntry(task("a"), "task", 1, 9)] };
  for (const merged of [merge(base, edited, closed), merge(base, closed, edited)]) {
    assert.deepEqual(merged.tasks.map(t => t.id), ["b", "c"]);
    assert.deepEqual(merged.history.map(e => e.id), ["a"]);
  }
  const reopened = merge(closed, base, closed);
  assert.deepEqual(reopened.history, []);
  assert.deepEqual(reopened.tasks.map(t => t.id), ["a", "b"]);
});

test("aba com a versão anterior não apaga prazos nem histórico", () => {
  const saved = serialize({ tasks: [task("a", { due: "2026-12-24T14:00" })], goals: [], history: [entry("h", null, "2026-12-24T10:00")] });
  const state = parse({ ...saved, items: ["a", "nova"], taskIds: ["a", "n"] });
  assert.equal(state.tasks[0].due, "2026-12-24T14:00");
  assert.equal(state.tasks[1].due, null);
  assert.equal(state.history.length, 1);
});

test("taxa, atraso médio e comparação com o período anterior", () => {
  const history = [
    entry("a", "2026-12-24T09:00", "2026-12-24T08:50"),
    entry("b", "2026-12-23T09:00", "2026-12-23T09:30"),
    entry("c", "2026-12-23T09:00", "2026-12-23T10:30"),
    entry("d", "2026-12-22T09:00", null),
    entry("e", null, "2026-12-22T09:00"),
    entry("f", "2026-12-15T09:00", "2026-12-15T08:00")
  ];
  const s = analyze(history, { period: PERIODS[0] }, NOW);
  assert.deepEqual(s.totals, { onTime: 1, late: 2, missed: 1, noDue: 1, total: 5, withDue: 4, rate: 25 });
  assert.equal(formatDelay(s.delay.task), "1 h");
  assert.equal(s.change, -75);
  assert.equal(s.timeline.length, 7);
  assert.equal(s.timeline.reduce((n, p) => n + p.withDue, 0), 4);
  assert.match(s.tips[0].text, /mais 1 item/);
});

test("dicas apontam o horário mais fraco", () => {
  const history = [1, 2, 3, 4, 5].flatMap(d => [
    entry(`m${d}`, `2026-12-0${d}T09:00`, `2026-12-0${d}T08:00`),
    entry(`n${d}`, `2026-12-0${d}T20:00`, null)
  ]);
  const { tips } = analyze(history, { period: all }, NOW);
  assert.ok(tips.some(t => t.title === "À noite você cumpre menos prazos"));
  assert.ok(tips.some(t => t.title === "50% não foram finalizadas"));
  assert.ok(tips.length <= 4);
});

test("histórico vazio não quebra", () => {
  for (const period of PERIODS) assert.equal(analyze([], { period }, NOW).totals.rate, null);
});
