// Ao publicar, aumente o ?v= aqui e no dashboard.html, para o navegador não
// misturar arquivos novos com os antigos do cache.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import { getAuth, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { getFirestore, doc, onSnapshot, runTransaction } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
import { newId, isBlank, progress, weights, normalizeGoals, parse, serialize, merge } from "./dados.js?v=2";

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
let state = { tasks: [], goals: [] }; // o que está na tela
let base = null;                      // o último estado conhecido do banco
let baseRev = 0;
const openGoals = new Set();
let showDone = false;

/* ---------- Banco ---------- */

const userDoc = () => doc(db, "tasks", userId);
const backupKey = () => `priorize-objetivos-${userId}`;

// Uma aba aberta com a versão antiga do site regrava o documento sem o campo
// goals. Nesse caso, os objetivos são recuperados daqui.
function readRemote(data) {
  const remote = parse(data);
  const lostGoals = remote.goals === null;
  if (lostGoals) {
    remote.goals = base?.goals ?? normalizeGoals(JSON.parse(localStorage.getItem(backupKey()) ?? "[]"));
  }
  return { remote, restore: lostGoals && remote.goals.length > 0 };
}

function setBase(next, rev) {
  base = next;
  baseRev = rev;
  localStorage.setItem(backupKey(), JSON.stringify(base.goals));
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
      $("board").hidden = false;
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
function showUndo(text, undo) {
  clearTimeout(toastTimer);
  const hide = () => { $("toast").hidden = true; };
  $("toast").replaceChildren(text, button("undo-btn", "Desfazer", "", () => {
    hide();
    undo();
    render();
    changed();
  }));
  $("toast").hidden = false;
  toastTimer = setTimeout(hide, 8000);
}

/* ---------- Tela ---------- */

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function button(className, text, label, onClick) {
  const node = el("button", className, text);
  node.type = "button";
  if (label) node.title = label, node.setAttribute("aria-label", label);
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

// Redesenhar no meio de um clique, de um arraste ou de um acento
// interromperia a pessoa. Nesses casos, a tela espera.
let pointerDown = false;
let composing = false;
let renderPending = false;

function requestRender() {
  if (pointerDown || composing) renderPending = true;
  else render();
}

function settle() {
  setTimeout(() => {
    if (pointerDown || composing) return;
    if (removeBlanks() || renderPending) render();
  }, 50);
}

document.addEventListener("pointerdown", () => { pointerDown = true; }, true);
for (const type of ["pointerup", "pointercancel"]) {
  document.addEventListener(type, () => { pointerDown = false; settle(); }, true);
}
document.addEventListener("compositionstart", () => { composing = true; });
document.addEventListener("compositionend", () => { composing = false; settle(); });

const activeGoals = () => state.goals.filter(g => !g.done);

// Apagar o texto só remove a linha depois que a pessoa sai do campo.
function removeBlanks() {
  const focused = document.activeElement?.dataset?.id ?? document.activeElement?.dataset?.weight;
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

const newTask = () => ({ id: newId(), text: "" });
const newSub = () => ({ id: newId(), text: "", done: false, weight: null });
const newGoal = () => ({ id: newId(), text: "", done: false, doneAt: null, subs: [] });

function ensureRows() {
  if (!state.tasks.length) state.tasks.push(newTask());
  if (!activeGoals().length) state.goals.push(newGoal());
}

function render(focusId) {
  renderPending = false;
  ensureRows();
  const active = document.activeElement;
  const field = !focusId && active?.dataset?.weight ? "weight" : "id";
  const id = focusId ?? active?.dataset?.[field];
  const selection = !focusId && id ? [active.selectionStart, active.selectionEnd] : null;

  renderList($("taskList"), state.tasks, taskRow, addTask, "Nova tarefa");
  renderList($("goalList"), activeGoals(), goalRow, addGoal, "Novo objetivo");
  renderDoneGoals();

  const input = id && document.querySelector(`input[data-${field}="${CSS.escape(id)}"]`);
  if (input) {
    input.focus();
    if (selection) input.setSelectionRange(...selection);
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
  const list = listOf(id).filter(i => i.subs === undefined || !i.done);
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
  showUndo(message, () => {
    const target = parentId ? find(parentId)?.subs : item.subs ? state.goals : state.tasks;
    target?.splice(index, 0, item);
  });
}

function taskRow(task, index) {
  return el("div", "item",
    el("div", "task",
      el("div", "task-number", String(index + 1)),
      textInput(task, "O que precisa ser feito hoje?", `Tarefa ${index + 1}`, {
        onEnter: () => nextOrAdd(task.id, addTask)
      }),
      el("div", "actions",
        dragHandle(task.id),
        button("check-btn", "✔", "Concluir tarefa", () => remove(task.id, "Tarefa concluída.")))));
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
        onInput: updateMeta,
        onEnter: () => nextOrAdd(goal.id, addGoal)
      }),
      el("div", "actions",
        dragHandle(goal.id),
        button("check-btn", "✔", "Concluir objetivo", () => finishGoal(goal.id)))),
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
  const row = el("div", sub.done ? "item sub done" : "item sub",
    check,
    textInput(sub, "Um passo para chegar lá", "Subobjetivo", {
      onInput: updateMeta,
      onEnter: () => nextOrAdd(sub.id, () => addSub(goalId))
    }),
    weightInput(sub, updateMeta),
    el("div", "actions",
      dragHandle(sub.id),
      button("check-btn", "✕", "Remover subobjetivo", () => remove(sub.id, "Subobjetivo removido."))));
  check.addEventListener("change", () => {
    find(sub.id).done = check.checked;
    row.classList.toggle("done", check.checked);
    updateMeta();
    changed();
  });
  return row;
}

function finishGoal(id) {
  const goal = find(id);
  if (isBlank(goal)) return;
  goal.done = true;
  goal.doneAt = Date.now();
  render();
  changed();
  showUndo("Objetivo concluído. Parabéns!", () => reopenGoal(id));
}

function reopenGoal(id) {
  const goal = find(id);
  if (goal) Object.assign(goal, { done: false, doneAt: null });
}

function renderDoneGoals() {
  const goals = state.goals.filter(g => g.done).sort((a, b) => b.doneAt - a.doneAt);
  if (!goals.length) return $("doneGoals").replaceChildren();

  const toggle = button("done-toggle", `${showDone ? "▾" : "▸"} Concluídos (${goals.length})`, "", () => {
    showDone = !showDone;
    render();
  });
  toggle.setAttribute("aria-expanded", showDone);
  $("doneGoals").replaceChildren(toggle, ...(showDone ? goals.map(goal => el("div", "done-goal",
    el("span", "done-text", goal.text),
    el("span", "done-date", new Date(goal.doneAt).toLocaleDateString("pt-BR")),
    button("link-btn", "Reabrir", "", () => { reopenGoal(goal.id); render(); changed(); }),
    button("link-btn", "Excluir", "", () => remove(goal.id, "Objetivo excluído."))
  )) : []));
}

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
    const list = listOf(id).filter(i => i.subs === undefined || !i.done);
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
