// Priorize como app: instalação e abertura em janela própria.
(() => {
  navigator.serviceWorker?.register("sw.js").catch(console.error);

  // O botão só aparece quando o navegador permite instalar e o app ainda não está instalado.
  const installBtn = document.getElementById("installBtn");
  let installPrompt = null;
  const offer = prompt => {
    installPrompt = prompt;
    installBtn.hidden = !prompt;
  };
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    offer(e);
  });
  window.addEventListener("appinstalled", () => offer(null));
  installBtn.addEventListener("click", () => {
    const prompt = installPrompt;
    offer(null); // cada convite só pode ser usado uma vez
    prompt?.prompt();
  });

  // Com o app já aberto, os atalhos do ícone trocam de tela sem recarregar a página.
  window.launchQueue?.setConsumer(({ targetURL }) => {
    if (!targetURL || !location.pathname.endsWith("/dashboard.html")) return;
    const { hash } = new URL(targetURL);
    if (hash) location.hash = hash;
  });
})();
