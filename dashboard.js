// Ao publicar, aumente o ?v= em todos os imports e no dashboard.html, para o navegador não
// misturar arquivos novos com os antigos do cache.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import { getAuth, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { getFirestore, doc, onSnapshot, runTransaction } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
import { newId, isBlank, progress, weights, parse, serialize, merge, toEntry, fromEntry,
  openTaskOf, goalName, setSubDone, completeLinked, reopenLinked } from "./dados.js?v=4";
import { deadline, isOverdue, nextTime, toDate, toDateTime, dueHint } from "./prazos.js?v=4";
import { el, button } from "./tela.js?v=4";
import { renderHistory } from "./historico.js?v=4";

const firebaseConfig = {
  apiKey: "AIzaSyBll8nZcmuncKUN7xiK2Ku7Xv7gR7z4HwY",
  authDomain: "priorize-55eb8.firebaseapp.com",
  projectId: "priorize-55eb8",
  storageBucket: "priorize-55eb8.firebasestorage.app",
  messagingSenderId: "876526282464",
  appId: "1:876526282464:web:e74908e7d0fa48fe041285"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = id => document.getElementById(id);

let userId = null;
let state = { tasks: [], goals: [], history: [] }; // o que está na tela
let base = null;                      // o último estado conhecido do banco
let baseRev = 0;
const openGoals = new Set();
const panelMode = new Map(); // id -> "late" ou "postpone", na pergunta de prazo vencido
let view = location.hash === "#historico" ? "history" : "list";

/* ---------- Banco ---------- */

const userDoc = () => doc(db, "tasks", userId);
const backupKey = () => `priorize-copia-${userId}`;

// Uma aba aberta com a primeira versão do site regrava o documento só com as
// tarefas. Nesse caso, os objetivos e o histórico são recuperados daqui.
function readRemote(data) {
  const remote = parse(data);
  const lostGoals = remote.goals === null;
  if (lostGoals) {
    const copy = base ?? JSON.parse(localStorage.getItem(backupKey()) ?? "null");
    remote.goals = copy?.goals ?? [];
    remote.history = copy?.history ?? [];
  }
  return { remote, restore: lostGoals && remote.goals.length + remote.history.length > 0 };
}

function setBase(next, rev) {
  base = next;
  baseRev = rev;
  localStorage.setItem(backupKey(), JSON.stringify({ goals: base.goals, history: base.history }));
}

let unsubscribe = null;
let loadTimer = null;

function listen() {
  unsubscribe?.();
  clearTimeout(loadTimer);
  if (!base) {
    showStatus("Carregando...");
    loadTimer = setTimeout(loadFailed, 12000);
  }
  unsubscribe = onSnapshot(userDoc(), { includeMetadataChanges: true }, snap => {
    // Sem conexão, o Firestore responde com um documento vazio do cache.
    if (snap.metadata.fromCache) return;
    clearTimeout(loadTimer);
    const data = snap.data();
    if (base && data?.rev < baseRev) return;

    const { remote, restore } = readRemote(data);
    const before = JSON.stringify(state);
    const firstLoad = !base;
    state = firstLoad ? structuredClone(remote) : merge(base, state, remote);
    setBase(remote, data?.rev ?? 0);
    if (firstLoad) {
      $("views").hidden = false;
      showView();
      showStatus("");
    }
    if (firstLoad || JSON.stringify(state) !== before) requestRender();
    if (restore) changed(0);
  }, error => {
    console.error(error);
    clearTimeout(loadTimer);
    loadFailed();
  });
}

function loadFailed() {
  showStatus(base
    ? "A conexão com a sua lista caiu."
    : "Não foi possível abrir a sua lista. Verifique a internet.", listen);
}

let dirty = false;
let saveTimer = null;
let saving = null;
let failures = 0;

function changed(delay = 150) {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, delay);
}

function save() {
  clearTimeout(saveTimer);
  saving ??= saveNow().finally(() => { saving = null; });
  return saving;
}

async function saveNow() {
  while (dirty) {
    dirty = false;
    const sent = structuredClone(state);
    const sentBase = base; // um aviso do banco pode trocar base durante a gravação
    try {
      const { merged, rev } = await runTransaction(db, async tx => {
        const data = (await tx.get(userDoc())).data();
        const merged = merge(sentBase, sent, readRemote(data).remote);
        const rev = Math.max(data?.rev ?? 0, baseRev) + 1;
        tx.set(userDoc(), { ...serialize(merged), rev }, { merge: true });
        return { merged, rev };
      });
      const before = JSON.stringify(state);
      state = merge(sent, state, merged);
      if (rev >= baseRev) setBase(parse(serialize(merged)), rev);
      if (JSON.stringify(state) !== before) requestRender();
      if (failures) showStatus("");
      failures = 0;
    } catch (error) {
      console.error(error);
      dirty = true;
      failures++;
      showStatus("Suas últimas mudanças ainda não foram salvas. Tentando de novo...");
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, Math.min(60000, 3000 * 2 ** (failures - 1)));
      return;
    }
  }
}

window.addEventListener("online", () => dirty && save());
document.addEventListener("visibilitychange", () => document.hidden && dirty && save());
window.addEventListener("beforeunload", e => {
  if (dirty || saving) e.preventDefault();
});

/* ---------- Avisos ---------- */

function showStatus(text, retry) {
  $("status").replaceChildren(text);
  $("status").hidden = !text;
  if (retry) $("status").append(button("status-btn", "Tentar de novo", "", retry));
}

let toastTimer = null;
const undoing = undo => () => {
  undo();
  render();
  changed();
};

function showToast(text, action, label = "Desfazer") {
  clearTimeout(toastTimer);
  const hide = () => { $("toast").hidden = true; };
  $("toast").replaceChildren(text);
  if (action) $("toast").append(button("undo-btn", label, "", () => {
    hide();
    action();
  }));
  $("toast").hidden = false;
  toastTimer = setTimeout(hide, 8000);
}

/* ---------- Tela ---------- */

// Redesenhar no meio de um clique, de um arraste ou de um acento
// interromperia a pessoa. Trocar um campo de data apagaria o que já foi
// digitado nele. Nesses casos, a tela espera.
let pointerDown = false;
let composing = false;
let renderPending = false;

const pickingDate = () => ["time", "date", "datetime-local"].includes(document.activeElement?.type);
const busy = () => pointerDown || composing || pickingDate();

function requestRender() {
  if (busy()) renderPending = true;
  else render();
}

function settle() {
  setTimeout(() => {
    if (busy()) return;
    if (removeBlanks() || renderPending) render();
  }, 50);
}

document.addEventListener("pointerdown", () => { pointerDown = true; }, true);
for (const type of ["pointerup", "pointercancel"]) {
  document.addEventListener(type, () => { pointerDown = false; settle(); }, true);
}
document.addEventListener("compositionstart", () => { composing = true; });
document.addEventListener("compositionend", () => { composing = false; settle(); });

// Apagar o texto só remove a linha depois que a pessoa sai do campo.
function removeBlanks() {
  const { id, weight, due } = document.activeElement?.dataset ?? {};
  const focused = id ?? weight ?? due;
  const keep = item => !isBlank(item) || item.id === focused;
  const before = JSON.stringify(serialize(state));
  const count = state.tasks.length + state.goals.length + state.goals.flatMap(g => g.subs).length;

  for (const goal of state.goals) goal.subs = goal.subs.filter(keep);
  state.goals = state.goals.filter(g => keep(g) || g.subs.length);
  state.tasks = state.tasks.filter(keep);
  ensureRows();

  if (JSON.stringify(serialize(state)) !== before) changed();
  return count !== state.tasks.length + state.goals.length + state.goals.flatMap(g => g.subs).length;
}

const newItem = () => ({ id: newId(), text: "", due: null, createdAt: Date.now(), postponed: 0 });
const newTask = newItem;
const newSub = () => ({ id: newId(), text: "", done: false, weight: null });
const newGoal = () => ({ ...newItem(), subs: [] });

function ensureRows() {
  if (!state.tasks.length) state.tasks.push(newTask());
  if (!state.goals.length) state.goals.push(newGoal());
}

function render(focusId) {
  renderPending = false;
  ensureRows();
  const active = document.activeElement;
  const field = (!focusId && ["weight", "due"].find(name => active?.dataset?.[name])) || "id";
  const id = focusId ?? active?.dataset?.[field];
  const selection = !focusId && id ? [active.selectionStart, active.selectionEnd] : null;

  renderList($("taskList"), state.tasks, taskRow, addTask, "Nova tarefa");
  renderList($("goalList"), state.goals, goalRow, addGoal, "Novo objetivo");
  if (view === "history") showHistory();

  const input = id && document.querySelector(`input[data-${field}="${CSS.escape(id)}"]`);
  if (input) {
    input.focus();
    if (selection?.[0] != null) input.setSelectionRange(...selection);
  }
}

function renderList(container, items, row, add, addLabel) {
  const rows = items.map(row);
  container.replaceChildren(
    el("div", "focus-group",
      el("div", "focus-text", "Foque nisso"),
      el("div", "brace"),
      el("div", "focus-items", ...rows.slice(0, 3))),
    el("div", "other-items", ...rows.slice(3)),
    button("add-btn", "+", addLabel, add)
  );
}

function textInput(item, placeholder, label, { onInput, onEnter }) {
  const input = el("input");
  input.type = "text";
  input.value = item.text;
  input.dataset.id = item.id;
  input.placeholder = placeholder;
  input.setAttribute("aria-label", label);
  let previous = item.text;
  input.addEventListener("focus", () => { previous = input.value.trim() ? input.value : previous; });
  input.addEventListener("input", () => {
    find(item.id).text = input.value;
    onInput?.();
    changed(800);
  });
  input.addEventListener("blur", () => {
    const current = find(item.id);
    // Um objetivo com subobjetivos não some por ficar sem texto.
    if (current?.subs?.some(s => !isBlank(s)) && isBlank(current)) {
      current.text = input.value = previous;
      onInput?.();
      changed();
    }
    settle();
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      onEnter();
    }
  });
  return input;
}

// O estado é trocado a cada mesclagem, então os itens são buscados pelo id.
function find(id) {
  for (const item of [...state.tasks, ...state.goals]) {
    if (item.id === id) return item;
    const sub = item.subs?.find(s => s.id === id);
    if (sub) return sub;
  }
}

function listOf(id) {
  return [state.tasks, state.goals, ...state.goals.map(g => g.subs)].find(l => l.some(i => i.id === id));
}

function addTo(list, create) {
  const blank = list.findLast(i => !i.done && isBlank(i));
  const item = blank ?? create();
  if (!blank) list.push(item);
  render(item.id);
}

const addTask = () => addTo(state.tasks, newTask);
const addGoal = () => addTo(state.goals, newGoal);
function addSub(goalId) {
  openGoals.add(goalId);
  addTo(find(goalId).subs, newSub);
}

function nextOrAdd(id, add) {
  const list = listOf(id);
  const next = list[list.findIndex(i => i.id === id) + 1];
  if (next) document.querySelector(`input[data-id="${CSS.escape(next.id)}"]`).focus();
  else add();
}

function remove(id, message) {
  const list = listOf(id);
  const index = list.findIndex(i => i.id === id);
  const [item] = list.splice(index, 1);
  const parentId = state.goals.find(g => g.subs === list)?.id;
  render();
  changed();
  if (isBlank(item)) return;
  showToast(message, undoing(() => {
    const target = parentId ? find(parentId)?.subs : item.subs ? state.goals : state.tasks;
    target?.splice(index, 0, item);
  }));
}

// Leva a pessoa até um item, sem abrir o teclado do celular.
function reveal(id) {
  const row = document.querySelector(`input[data-id="${CSS.escape(id)}"]`)?.closest(".item");
  if (!row) return;
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "center", behavior: "smooth" });
}

// Etiqueta com o objetivo de onde a tarefa veio.
function goalTag({ goalId, subId, goal }) {
  const name = goalName(state, { goalId, goal });
  const tag = state.goals.some(g => g.id === goalId)
    ? button("goal-tag", name, `Ver o objetivo: ${name}`, () => {
      openGoals.add(goalId);
      render();
      reveal(find(subId) ? subId : goalId);
    })
    : el("span", "goal-tag", name);
  tag.dataset.goal = goalId;
  return tag;
}

function updateTags(goalId) {
  for (const tag of document.querySelectorAll(`.goal-tag[data-goal="${CSS.escape(goalId)}"]`)) {
    const name = goalName(state, { goalId });
    tag.textContent = name;
    tag.title = `Ver o objetivo: ${name}`;
    tag.setAttribute("aria-label", tag.title);
  }
}

// Cria a tarefa do dia ligada ao subobjetivo, no fim da lista.
function doToday(goalId, subId) {
  const sub = find(subId);
  if (!sub || sub.done || isBlank(sub) || openTaskOf(state, subId)) return render();
  const link = { goalId, subId, goal: goalName(state, { goalId }), marked: false };
  const task = { ...newTask(), text: sub.text.trim(), link };
  state.tasks = [...state.tasks.filter(t => !isBlank(t)), task];
  render();
  changed();
  document.querySelector(`[data-today="${CSS.escape(subId)}"]`)?.focus({ preventScroll: true });
  showToast(`Entrou nas tarefas do dia, na posição ${state.tasks.length}.`,
    undoing(() => { state.tasks = state.tasks.filter(t => t.id !== task.id); }));
}

function todayButton(sub, goalId) {
  if (sub.done || isBlank(sub)) return [];
  const task = openTaskOf(state, sub.id);
  const node = task
    ? button("today-btn added", "✔ Nas tarefas do dia", "Ver a tarefa do dia", () => reveal(task.id))
    : button("today-btn", "+ Fazer hoje", "", () => doToday(goalId, sub.id));
  node.dataset.today = sub.id;
  return [node];
}

function taskRow(task, index) {
  const due = dueArea(task.id);
  if (task.link) due.querySelector(".due-line").append(goalTag(task.link));
  return el("div", "item",
    el("div", "task",
      el("div", "task-number", String(index + 1)),
      textInput(task, "O que precisa ser feito hoje?", `Tarefa ${index + 1}`, {
        onEnter: () => nextOrAdd(task.id, addTask)
      }),
      el("div", "actions",
        dragHandle(task.id),
        button("check-btn", "✔", "Concluir tarefa", () => checkItem(task.id)))),
    due);
}

function goalRow(goal, index) {
  const isOpen = openGoals.has(goal.id);
  const meta = el("div", "goal-meta");
  const hint = el("div", "weight-hint");
  const updateMeta = () => {
    const current = find(goal.id);
    meta.replaceChildren(...goalMeta(current));
    const { shares, total } = weights(current);
    for (const input of row.querySelectorAll("input[data-weight]")) {
      input.placeholder = formatWeight(shares.get(input.dataset.weight));
    }
    hint.textContent = !shares.size || Math.abs(total - 100) < 0.05 ? ""
      : total < 100 ? `Os subobjetivos somam ${formatWeight(total)}%. Faltam ${formatWeight(100 - total)}%.`
      : `Os subobjetivos somam ${formatWeight(total)}%. O progresso foi ajustado para caber em 100%.`;
  };

  const row = el("div", "item",
    el("div", "task",
      el("div", "task-number", String(index + 1)),
      textInput(goal, "O que você quer alcançar?", `Objetivo ${index + 1}`, {
        onInput: () => { updateMeta(); updateTags(goal.id); },
        onEnter: () => nextOrAdd(goal.id, addGoal)
      }),
      el("div", "actions",
        dragHandle(goal.id),
        button("check-btn", "✔", "Concluir objetivo", () => checkItem(goal.id)))),
    dueArea(goal.id),
    meta);

  if (isOpen && goal.subs.length) {
    row.append(el("div", "subs",
      ...goal.subs.map(sub => subRow(sub, goal.id, updateMeta)),
      hint,
      button("add-sub-btn", "+ Subobjetivo", "", () => addSub(goal.id))));
  }
  updateMeta();
  return row;
}

function goalMeta(goal) {
  if (!goal.subs.length) {
    return isBlank(goal) ? [] : [button("split-btn", "+ Dividir em subobjetivos", "", () => addSub(goal.id))];
  }
  const { done, total, percent } = progress(goal);
  const isOpen = openGoals.has(goal.id);
  const toggle = button("toggle-btn", isOpen ? "▾" : "▸",
    isOpen ? "Recolher subobjetivos" : "Ver subobjetivos", () => {
      isOpen ? openGoals.delete(goal.id) : openGoals.add(goal.id);
      render();
    });
  toggle.setAttribute("aria-expanded", isOpen);

  const fill = el("div", "progress-fill");
  fill.style.width = `${percent}%`;
  const bar = el("div", "progress", fill);
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Progresso do objetivo");
  bar.setAttribute("aria-valuemin", 0);
  bar.setAttribute("aria-valuemax", 100);
  bar.setAttribute("aria-valuenow", percent);

  return [toggle, bar, el("div", "progress-text", el("strong", "", `${percent}%`), ` ${done} de ${total}`)];
}

const formatWeight = value => value == null ? "" : String(Math.round(value * 10) / 10).replace(".", ",");

function parseWeight(text) {
  const value = parseFloat(text.replace(",", "."));
  return Number.isNaN(value) ? null : Math.min(100, Math.max(0, value));
}

function weightInput(sub, updateMeta) {
  const input = el("input");
  input.type = "text";
  input.inputMode = "decimal";
  input.maxLength = 5;
  input.value = formatWeight(sub.weight);
  input.dataset.weight = sub.id;
  input.title = "Quanto este passo representa do objetivo. Vazio: divide o que sobra.";
  input.setAttribute("aria-label", "Porcentagem do objetivo");
  input.addEventListener("input", () => {
    find(sub.id).weight = parseWeight(input.value);
    updateMeta();
    changed(800);
  });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("blur", () => {
    input.value = formatWeight(find(sub.id)?.weight);
    settle();
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") input.blur();
  });
  return el("label", "weight", input, "%");
}

function subRow(sub, goalId, updateMeta) {
  const check = el("input", "sub-check");
  check.type = "checkbox";
  check.checked = sub.done;
  check.setAttribute("aria-label", "Subobjetivo concluído");
  const today = el("div", "sub-today");
  const update = () => {
    today.replaceChildren(...todayButton(find(sub.id), goalId));
    updateMeta();
  };
  const row = el("div", sub.done ? "item sub done" : "item sub",
    check,
    textInput(sub, "Um passo para chegar lá", "Subobjetivo", {
      onInput: update,
      onEnter: () => nextOrAdd(sub.id, () => addSub(goalId))
    }),
    weightInput(sub, updateMeta),
    el("div", "actions",
      dragHandle(sub.id),
      button("check-btn", "✕", "Remover subobjetivo", () => remove(sub.id, "Subobjetivo removido."))),
    today);
  today.append(...todayButton(sub, goalId));
  check.addEventListener("change", () => {
    setSubDone(find(sub.id), check.checked);
    row.classList.toggle("done", check.checked);
    update();
    changed();
    const task = check.checked && openTaskOf(state, sub.id);
    if (task) showToast("Subobjetivo concluído. A tarefa do dia ligada a ele continua aberta.", () => {
      if (find(task.id)) checkItem(task.id, !!find(sub.id)?.done);
    }, "Concluir a tarefa");
  });
  return row;
}

/* ---------- Prazo e finalização ---------- */

// Linha do prazo e, se ele já passou, a pergunta sobre o que aconteceu.
function dueArea(id) {
  const isGoal = !!find(id).subs;
  const input = el("input", "due-input");
  input.type = isGoal ? "date" : "time";
  input.dataset.due = id;
  input.setAttribute("aria-label", isGoal ? "Data do prazo" : "Horário do prazo");
  if (isGoal) input.max = "9999-12-31";
  const hint = el("span", "due-hint");
  const clear = button("due-clear", "✕", "Tirar o prazo", () => {
    setDue(id, null);
    refresh();
  });
  const line = el("div", "due-line", el("label", "due-label", "Prazo ", input), clear, hint);
  const area = el("div", "due-area", line);

  const shown = () => {
    const { due } = find(id) ?? {};
    return !due ? "" : isGoal ? due : due.slice(11);
  };
  const refresh = () => {
    const item = find(id);
    if (!item) return;
    const overdue = isOverdue(item);
    hint.textContent = dueHint(item.due);
    hint.classList.toggle("overdue", overdue);
    clear.hidden = !item.due;
    if (document.activeElement !== input) input.value = shown();
    // A linha fica no lugar: trocá-la no meio de um clique cancelaria o clique.
    area.querySelector(".overdue-panel")?.remove();
    if (overdue) area.append(overduePanel(id, isGoal, refresh));
  };

  // Enquanto a pessoa troca uma parte do horário, o campo pode ficar vazio.
  // Vazio só vale quando ela sai do campo.
  input.addEventListener("change", () => {
    if (!input.value || input.value === shown()) return;
    if (isGoal && input.value < "2000") return; // ano ainda incompleto
    setDue(id, isGoal ? input.value : nextTime(input.value));
    hint.textContent = dueHint(find(id).due);
    clear.hidden = false;
  });
  input.addEventListener("blur", () => {
    if (find(id)?.due && !input.value && !input.validity.badInput) setDue(id, null);
    refresh();
    settle();
  });
  refresh();
  return area;
}

function setDue(id, due) {
  const item = find(id);
  if (!item || item.due === due) return;
  if (due && isOverdue(item)) item.postponed = (item.postponed ?? 0) + 1;
  item.due = due;
  panelMode.delete(id);
  changed();
}

function overduePanel(id, isGoal, refresh) {
  const { due } = find(id);
  const mode = panelMode.get(id);
  const setMode = next => {
    next ? panelMode.set(id, next) : panelMode.delete(id);
    refresh();
    document.querySelector(`[data-panel="${CSS.escape(id)}"] :is(input, button)`)?.focus();
  };
  const panel = el("div", "overdue-panel");
  panel.dataset.panel = id;

  if (!mode) {
    panel.append(
      el("p", "", isGoal ? "Este objetivo foi finalizado?" : "Esta tarefa foi finalizada?"),
      el("div", "answers",
        button("answer on-time", "✔ Dentro do prazo", "", () => finish(id, deadline(due), "Registrado: dentro do prazo.")),
        button("answer late", "! Fora do prazo", "", () => setMode("late")),
        button("answer missed", isGoal ? "✕ Não finalizado" : "✕ Não finalizada", "", () => finish(id, null, `Registrado: ${isGoal ? "não finalizado" : "não finalizada"}.`)),
        button("answer", "Ainda vou fazer", "", () => setMode("postpone"))));
    return panel;
  }

  const now = new Date();
  const format = isGoal ? toDate : toDateTime;
  const late = mode === "late";
  const input = el("input", "due-input");
  input.type = isGoal ? "date" : "datetime-local";
  if (late) {
    input.value = input.max = format(now);
    input.min = due;
  } else {
    input.min = format(now);
    input.value = isGoal
      ? toDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7))
      : toDateTime(new Date(now.getTime() + 3600000));
  }
  const error = el("p", "panel-error");
  error.setAttribute("role", "alert");

  const confirm = () => {
    const value = input.value;
    if (!value) return error.textContent = "Preencha a data.";
    const moment = isGoal ? new Date(`${value}T12:00`).getTime() : new Date(value).getTime();
    if (late) {
      if (value > format(new Date())) return error.textContent = "Essa data ainda não chegou.";
      if (value <= due) return error.textContent = "Essa data está dentro do prazo. Volte e escolha “Dentro do prazo”.";
      finish(id, Math.min(moment, Date.now()), "Registrado: fora do prazo.");
    } else {
      if (deadline(value) < Date.now()) return error.textContent = "Escolha uma data que ainda não passou.";
      setDue(id, value);
      render();
    }
  };
  input.addEventListener("keydown", e => { if (e.key === "Enter") confirm(); });
  input.addEventListener("blur", settle);

  panel.append(
    el("label", "", late ? "Quando foi finalizado? " : "Qual é o novo prazo? ", input),
    error,
    el("div", "answers",
      button("answer primary", "Salvar", "", confirm),
      button("answer", "Voltar", "", () => setMode(null))));
  return panel;
}

// Com o prazo vencido, o ✔ não diz quando a tarefa ficou pronta. A pergunta diz.
function checkItem(id, together = false) {
  const item = find(id);
  if (isBlank(item)) {
    if (!item.subs) remove(id);
    return;
  }
  if (isOverdue(item)) {
    const panel = document.querySelector(`[data-panel="${CSS.escape(id)}"]`);
    if (!panel) return render();
    panel.classList.remove("attention");
    void panel.offsetWidth; // reinicia a animação
    panel.classList.add("attention");
    panel.querySelector("button, input").focus();
    return;
  }
  finish(id, Date.now(), item.subs ? "Objetivo concluído. Parabéns!" : "Tarefa concluída.", together);
}

const shorten = text => text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;

function finish(id, doneAt, message, together) {
  const list = listOf(id);
  const index = list.findIndex(i => i.id === id);
  const [item] = list.splice(index, 1);
  const entry = toEntry(item, item.subs ? "goal" : "task", index + 1, doneAt);
  state.history.push(entry);
  const goal = completeLinked(state, entry, together);
  if (goal) message += ` “${shorten(goalName(state, entry.link))}” está em ${progress(goal).percent}%.`;
  panelMode.delete(id);
  render();
  changed();
  showToast(message, undoing(() => reopen(id, index)));
}

function reopen(id, index = Infinity) {
  const position = state.history.findIndex(e => e.id === id);
  if (position < 0) return false;
  const [entry] = state.history.splice(position, 1);
  const subReopened = reopenLinked(state, entry);
  const list = entry.kind === "goal" ? state.goals : state.tasks;
  const blank = list.findIndex(isBlank);
  list.splice(Math.min(index, blank < 0 ? list.length : blank), 0, fromEntry(entry));
  return subReopened;
}

function deleteEntry(id) {
  const index = state.history.findIndex(e => e.id === id);
  const [entry] = state.history.splice(index, 1);
  render();
  changed();
  showToast("Excluído do histórico.", undoing(() => state.history.splice(index, 0, entry)));
}

// Atualiza a tela quando um prazo vence ou quando o dia vira.
const dueSignature = () => [...state.tasks, ...state.goals].map(i => dueHint(i.due)).join("|");
let lastSignature = "";
setInterval(() => {
  const signature = dueSignature();
  if (signature === lastSignature) return;
  lastSignature = signature;
  if (base) requestRender();
}, 15000);

/* ---------- Lista ou histórico ---------- */

function showHistory() {
  renderHistory($("history"), state, {
    reopen: id => {
      const subReopened = reopen(id);
      render();
      changed();
      showToast(subReopened ? "De volta à lista. O subobjetivo também foi reaberto." : "De volta à lista.");
    },
    remove: deleteEntry,
    openList: () => { location.hash = ""; }
  });
}

function showView() {
  $("board").hidden = view !== "list";
  $("history").hidden = view !== "history";
  for (const [id, name] of [["listTab", "list"], ["historyTab", "history"]]) {
    if (name === view) $(id).setAttribute("aria-current", "page");
    else $(id).removeAttribute("aria-current");
  }
}

window.addEventListener("hashchange", () => {
  view = location.hash === "#historico" ? "history" : "list";
  if (!base) return;
  showView();
  render();
  window.scrollTo(0, 0);
});

/* ---------- Arrastar (mouse, dedo ou setas do teclado) ---------- */

function move(id, targetId) {
  const list = listOf(id);
  const from = list.findIndex(i => i.id === id);
  const to = list.findIndex(i => i.id === targetId);
  if (from < 0 || to < 0 || from === to) return;
  list.splice(to, 0, ...list.splice(from, 1));
  render();
  changed();
}

const rowId = row => row.querySelector("input[data-id]").dataset.id;

function dragHandle(id) {
  const handle = button("drag-handle", "✥", "Arraste para mudar a prioridade");
  handle.dataset.handle = id;
  let target = null;

  const mark = row => {
    if (row === target) return;
    target?.classList.remove("drag-over");
    target = row;
    target?.classList.add("drag-over");
  };

  handle.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    handle.setPointerCapture(e.pointerId);
    handle.closest(".item").classList.add("dragging");
  });
  handle.addEventListener("pointermove", e => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const list = listOf(id);
    let row = document.elementFromPoint(e.clientX, e.clientY)?.closest(".item");
    while (row && !list?.some(i => i.id === rowId(row))) row = row.parentElement.closest(".item");
    mark(row && rowId(row) !== id ? row : null);
    if (e.clientY < 120) window.scrollBy(0, -12);
    else if (e.clientY > innerHeight - 60) window.scrollBy(0, 12);
  });
  const finish = drop => () => {
    const targetId = target && rowId(target);
    mark(null);
    handle.closest(".item")?.classList.remove("dragging");
    if (drop && targetId) move(id, targetId);
  };
  handle.addEventListener("pointerup", finish(true));
  handle.addEventListener("pointercancel", finish(false));

  handle.addEventListener("keydown", e => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const list = listOf(id);
    const neighbor = list[list.findIndex(i => i.id === id) + step];
    if (neighbor) move(id, neighbor.id);
    document.querySelector(`[data-handle="${CSS.escape(id)}"]`)?.focus();
  });
  return handle;
}

/* ---------- Login ---------- */

onAuthStateChanged(auth, user => {
  if (!user) {
    window.location.href = "index.html";
    return;
  }
  userId = user.uid;
  $("userName").textContent = user.displayName || "Usuário";
  $("userEmail").textContent = user.email || "";
  listen();
});

$("logoutBtn").addEventListener("click", async () => {
  if (dirty || saving) await save();
  if (dirty && !confirm("Suas últimas mudanças ainda não foram salvas. Sair mesmo assim?")) return;
  dirty = false;
  clearTimeout(saveTimer);
  unsubscribe?.();
  if (userId) localStorage.removeItem(backupKey());
  await signOut(auth);
  window.location.href = "index.html";
});
