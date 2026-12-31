const button = document.getElementById("copy");
if (navigator.clipboard) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.getElementById("cmd").textContent);
      button.textContent = "Copied";
    } catch { button.textContent = "Copy failed"; }
    setTimeout(() => { button.textContent = "Copy commands"; }, 1600);
  });
}

/* On a wide screen the report opens in place. On a phone the link simply goes there. */
const live = document.getElementById("live");
live.addEventListener("click", (event) => {
  if (innerWidth < 900 || event.metaKey || event.ctrlKey || event.shiftKey || !document.querySelector("#report picture")) return;
  event.preventDefault();
  const frame = document.createElement("iframe");
  frame.src = live.href;
  frame.title = "NEURON trace viewer, version 3 of the invoice agent";
  document.querySelector("#report picture").replaceWith(frame);
  live.textContent = "Open in its own page";
  frame.focus();
});
