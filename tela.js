// Peças de tela usadas pela lista e pelo histórico.

export function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export function button(className, text, label, onClick) {
  const node = el("button", className, text);
  node.type = "button";
  if (label) node.title = label, node.setAttribute("aria-label", label);
  if (onClick) node.addEventListener("click", onClick);
  return node;
}
