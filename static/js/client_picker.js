/**
 * Searchable "combobox" for picking a client out of a potentially large list.
 * Shows the most recently created clients by default, live-searches the
 * server (/users/api/search) as the person types, and stores the chosen
 * user_id in a hidden field.
 *
 * config = {
 *   inputId, hiddenId, dropdownId,
 *   recent: [{user_id, label, sublabel}, ...],   // initial/default list
 *   onSelect: function(user) {}                   // optional callback
 * }
 */
function initClientPicker(config) {
  const input = document.getElementById(config.inputId);
  const hidden = document.getElementById(config.hiddenId);
  const dropdown = document.getElementById(config.dropdownId);
  if (!input || !hidden || !dropdown) return;

  let debounceTimer = null;
  let currentResults = config.recent || [];

  function renderResults(results, headerLabel) {
    dropdown.innerHTML = "";
    if (headerLabel) {
      const h = document.createElement("div");
      h.className = "px-3 py-1.5 text-[10px] font-bold uppercase text-slate-400 bg-slate-50 sticky top-0";
      h.textContent = headerLabel;
      dropdown.appendChild(h);
    }
    if (!results.length) {
      const empty = document.createElement("div");
      empty.className = "px-3 py-3 text-xs text-slate-400";
      empty.textContent = "No matching clients found.";
      dropdown.appendChild(empty);
    }
    results.forEach(u => {
      const item = document.createElement("div");
      item.className = "px-3 py-2 hover:bg-blue-50 cursor-pointer text-sm border-b border-slate-50 last:border-0";
      item.innerHTML = `<div class="font-semibold text-slate-800">${u.label}</div><div class="text-[11px] text-slate-400">${u.sublabel || ""}</div>`;
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        hidden.value = u.user_id;
        input.value = u.label;
        dropdown.classList.add("hidden");
        if (config.onSelect) config.onSelect(u);
      });
      dropdown.appendChild(item);
    });
    dropdown.classList.remove("hidden");
  }

  input.addEventListener("focus", () => {
    if (!input.value.trim()) {
      renderResults(currentResults, "Recently added clients");
    } else {
      renderResults(currentResults);
    }
  });

  input.addEventListener("input", () => {
    hidden.value = "";
    const q = input.value.trim();
    clearTimeout(debounceTimer);
    if (!q) {
      currentResults = config.recent || [];
      renderResults(currentResults, "Recently added clients");
      return;
    }
    debounceTimer = setTimeout(() => {
      fetch(`/users/api/search?q=${encodeURIComponent(q)}&limit=20`)
        .then(r => r.json())
        .then(results => {
          currentResults = results;
          renderResults(results);
        })
        .catch(() => {});
    }, 200);
  });

  document.addEventListener("click", (e) => {
    if (!dropdown.contains(e.target) && e.target !== input) {
      dropdown.classList.add("hidden");
    }
  });
}
