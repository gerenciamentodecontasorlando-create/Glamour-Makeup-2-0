import { dbApi } from "./db.js";

/**
 * Glamour Makeup (PWA Offline-First)
 * - Estoque (IndexedDB)
 * - Diário de Vendas (baixa estoque + lança no caixa automaticamente)
 * - Livro Caixa (manual + automático)
 * - Relatórios (período)
 * - Backup/Restore (JSON)
 * - Exportação (CSV)
 * - "PDF" (offline): via janela de impressão -> Salvar como PDF
 */

const $ = (q) => document.querySelector(q);
const $$ = (q) => Array.from(document.querySelectorAll(q));

const uid = () => crypto.randomUUID?.() || (Date.now() + "-" + Math.random().toString(16).slice(2));
const nowISO = () => new Date().toISOString();
const toDateInput = (d) => new Date(d).toISOString().slice(0, 10);

const fmtBRL = (n) =>
  (Number(n || 0)).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function parseMoney(str) {
  if (typeof str === "number") return str;
  const s = String(str || "").trim();
  if (!s) return 0;
  const clean = s.replace(/[R$\s]/g, "").replace(/\./g, "").replace(",", ".");
  const v = Number(clean);
  return Number.isFinite(v) ? v : 0;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatDateTime(iso) {
  return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function setStatus(msg, ok = true) {
  $("#statusText").textContent = msg;
  $("#dotSync").style.background = ok ? "#2ecc71" : "#ff4d4d";
  $("#dotSync").style.boxShadow = ok
    ? "0 0 0 6px rgba(46,204,113,.12)"
    : "0 0 0 6px rgba(255,77,77,.14)";
}

/** App state (em memória) */
let products = [];
let sales = [];
let cash = [];
let editingProductId = null;

let currentSale = { customer: "", payment: "Dinheiro", items: [] };

/* ---------- helpers de negócio ---------- */
function productMargin(p) {
  const cost = Number(p.cost || 0),
    price = Number(p.price || 0);
  if (price <= 0) return 0;
  return ((price - cost) / price) * 100;
}

function findProductByInput(text) {
  const t = (text || "").toLowerCase().trim();
  return (
    products.find((p) => p.name.toLowerCase() === t) ||
    products.find((p) => (p.sku || "").toLowerCase() === t) ||
    products.find((p) =>
      (`${p.name} ${(p.sku || "")} ${(p.category || "")}`.toLowerCase().includes(t))
    )
  );
}

function refreshDatalist() {
  const dl = $("#productsDatalist");
  dl.innerHTML = "";
  for (const p of products) {
    const o = document.createElement("option");
    o.value = `${p.name}${p.sku ? " • " + p.sku : ""}`;
    dl.appendChild(o);
  }
}

/* ---------- UI: Produtos ---------- */
function renderProducts() {
  const q = ($("#searchProduct").value || "").toLowerCase().trim();
  const tbody = $("#productsTbody");
  tbody.innerHTML = "";

  const filtered = products
    .filter((p) => !q || (`${p.name} ${p.sku || ""} ${p.category || ""} ${p.supplier || ""}`.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const p of filtered) {
    const low = Number(p.stock || 0) <= Number(p.minStock || 0);

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div><strong>${escapeHtml(p.name)}</strong></div>
        <div class="muted">${escapeHtml(p.sku || "")}${p.sku ? " • " : ""}${escapeHtml(p.supplier || "")}</div>
      </td>
      <td>${escapeHtml(p.category || "-")}</td>
      <td>${Number(p.stock || 0)}</td>
      <td>${Number(p.minStock || 0)}</td>
      <td>${fmtBRL(p.cost || 0)}</td>
      <td>${fmtBRL(p.price || 0)}</td>
      <td><span class="pill ${low ? "low" : ""}">${low ? "⚠️" : "✅"} ${productMargin(p).toFixed(0)}%</span></td>
      <td style="white-space:nowrap; text-align:right;">
        <button class="iconBtn" data-edit="${p.id}">Editar</button>
      </td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => openProductModal(btn.getAttribute("data-edit")));
  });
}

function openProductModal(id = null) {
  editingProductId = id;
  $("#productModalTitle").textContent = id ? "Editar produto" : "Novo produto";
  $("#btnDeleteProduct").hidden = !id;

  const p = id ? products.find((x) => x.id === id) : null;

  $("#pName").value = p?.name || "";
  $("#pCategory").value = p?.category || "";
  $("#pSku").value = p?.sku || "";
  $("#pStock").value = p?.stock ?? 0;
  $("#pMin").value = p?.minStock ?? 0;
  $("#pCost").value = p ? String(p.cost ?? 0).replace(".", ",") : "";
  $("#pPrice").value = p ? String(p.price ?? 0).replace(".", ",") : "";
  $("#pSupplier").value = p?.supplier || "";
  $("#pNotes").value = p?.notes || "";

  $("#productModal").showModal();
}

async function saveProduct() {
  const name = $("#pName").value.trim();
  if (!name) return alert("Nome do produto é obrigatório.");

  const obj = {
    id: editingProductId || uid(),
    name,
    category: $("#pCategory").value.trim(),
    sku: $("#pSku").value.trim(),
    stock: Number($("#pStock").value || 0),
    minStock: Number($("#pMin").value || 0),
    cost: parseMoney($("#pCost").value),
    price: parseMoney($("#pPrice").value),
    supplier: $("#pSupplier").value.trim(),
    notes: $("#pNotes").value.trim(),
    updatedAt: nowISO(),
    createdAt: editingProductId
      ? products.find((p) => p.id === editingProductId)?.createdAt || nowISO()
      : nowISO(),
  };

  await dbApi.put(dbApi.STORES.products, obj);

  $("#productModal").close();
  setStatus("Produto salvo.", true);
  await refreshAll();
}

async function deleteProduct() {
  if (!editingProductId) return;
  if (!confirm("Excluir este produto?")) return;
  await dbApi.del(dbApi.STORES.products, editingProductId);
  $("#productModal").close();
  setStatus("Produto excluído.", true);
  await refreshAll();
}

/* ---------- Reposição / Painel ---------- */
function renderLowStock() {
  const q = ($("#searchLow").value || "").toLowerCase().trim();
  const box = $("#lowStockList");
  box.innerHTML = "";

  const lows = products
    .filter((p) => Number(p.stock || 0) <= Number(p.minStock || 0))
    .filter((p) => !q || (`${p.name} ${p.category || ""} ${p.sku || ""}`.toLowerCase().includes(q)))
    .sort((a, b) => Number(a.stock || 0) - Number(b.stock || 0));

  if (!lows.length) {
    box.innerHTML = `<div class="hint">Sem alertas agora. Glamour no controle. ✨</div>`;
    return;
  }

  for (const p of lows) {
    const need = Math.max(0, Number(p.minStock || 0) - Number(p.stock || 0));
    const div = document.createElement("div");
    div.className = "listItem";
    div.innerHTML = `
      <div>
        <strong>${escapeHtml(p.name)}</strong>
        <div class="muted">${escapeHtml(p.category || "Sem categoria")} • Estoque: ${p.stock} • Alerta: ${p.minStock}</div>
      </div>
      <div style="text-align:right;">
        <div class="pill low">Repor +${need}</div>
      </div>
    `;
    box.appendChild(div);
  }
}

function renderDashboard() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const end = start + 86400000 - 1;

  const todays = sales.filter((s) => {
    const t = new Date(s.createdAt).getTime();
    return t >= start && t <= end;
  });

  const count = todays.length;
  const revenue = todays.reduce((a, s) => a + Number(s.total || 0), 0);
  const profit = todays.reduce((a, s) => a + Number(s.profit || 0), 0);

  $("#kpiSalesCount").textContent = String(count);
  $("#kpiRevenue").textContent = fmtBRL(revenue);
  $("#kpiProfit").textContent = fmtBRL(profit);

  const tbody = $("#recentSalesTbody");
  tbody.innerHTML = "";

  todays
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 8)
    .forEach((s) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${new Date(s.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</td>
        <td>${escapeHtml(s.items.map((i) => `${i.qty}x ${i.name}`).join(", ").slice(0, 70))}</td>
        <td>${fmtBRL(s.total)}</td>
        <td>${escapeHtml(s.payment)}</td>
        <td>${fmtBRL(s.profit)}</td>
      `;
      tbody.appendChild(tr);
    });

  renderLowStock();
}

/* ---------- Venda (carrinho) ---------- */
function calcSaleTotals() {
  const total = currentSale.items.reduce((a, i) => a + i.total, 0);
  const profit = currentSale.items.reduce((a, i) => a + i.profit, 0);
  $("#saleTotal").textContent = fmtBRL(total);
  $("#saleProfit").textContent = fmtBRL(profit);
}

function renderSaleItems() {
  const tbody = $("#saleItemsTbody");
  tbody.innerHTML = "";

  currentSale.items.forEach((it, idx) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(it.name)}</strong></td>
      <td>${it.qty}</td>
      <td>${fmtBRL(it.price)}</td>
      <td>${fmtBRL(it.total)}</td>
      <td>${fmtBRL(it.profit)}</td>
      <td style="text-align:right;"><button class="iconBtn" data-rm="${idx}">Remover</button></td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("[data-rm]").forEach((b) => {
    b.addEventListener("click", () => {
      const idx = Number(b.getAttribute("data-rm"));
      currentSale.items.splice(idx, 1);
      renderSaleItems();
      calcSaleTotals();
    });
  });
}

function clearSale() {
  currentSale = { customer: "", payment: "Dinheiro", items: [] };
  $("#saleCustomer").value = "";
  $("#salePayment").value = "Dinheiro";
  $("#saleAddProduct").value = "";
  $("#saleItemQty").value = 1;
  renderSaleItems();
  calcSaleTotals();
}

function addItemToSale() {
  const text = $("#saleAddProduct").value.trim();
  const qty = Math.max(1, Number($("#saleItemQty").value || 1));
  if (!text) return;

  const p = findProductByInput(text);
  if (!p) return alert("Não achei esse produto. Cadastra em Produtos.");

  const price = Number(p.price || 0);
  const cost = Number(p.cost || 0);

  currentSale.items.push({
    productId: p.id,
    name: p.name,
    qty,
    price,
    cost,
    total: price * qty,
    profit: (price - cost) * qty,
  });

  $("#saleAddProduct").value = "";
  $("#saleItemQty").value = 1;
  renderSaleItems();
  calcSaleTotals();
}

async function saveSale() {
  if (!currentSale.items.length) return alert("Adiciona pelo menos 1 item.");

  // valida estoque
  for (const it of currentSale.items) {
    const p = products.find((x) => x.id === it.productId);
    if (!p) return alert("Produto não encontrado: " + it.name);
    if (Number(p.stock || 0) < it.qty) return alert(`Estoque insuficiente de "${p.name}".`);
  }

  const total = currentSale.items.reduce((a, i) => a + i.total, 0);
  const profit = currentSale.items.reduce((a, i) => a + i.profit, 0);

  const sale = {
    id: uid(),
    createdAt: nowISO(),
    customer: $("#saleCustomer").value.trim(),
    payment: $("#salePayment").value,
    items: currentSale.items.map((i) => ({ ...i })),
    total,
    profit,
  };

  // baixa estoque
  for (const it of sale.items) {
    const p = products.find((x) => x.id === it.productId);
    p.stock = Math.max(0, Number(p.stock || 0) - it.qty);
    p.updatedAt = nowISO();
    await dbApi.put(dbApi.STORES.products, p);
  }

  // caixa automático (entrada)
  await dbApi.put(dbApi.STORES.cash, {
    id: uid(),
    createdAt: sale.createdAt,
    type: "Entrada",
    desc: `Venda (${sale.payment})${sale.customer ? " - " + sale.customer : ""}`,
    value: sale.total,
    origin: "Venda",
    refId: sale.id,
  });

  await dbApi.put(dbApi.STORES.sales, sale);

  setStatus("Venda salva + caixa atualizado.", true);
  clearSale();
  await refreshAll();
}

/* ---------- Diário de vendas ---------- */
function getFilteredSales() {
  const from = $("#salesFrom").value ? new Date($("#salesFrom").value).getTime() : null;
  const to = $("#salesTo").value ? new Date($("#salesTo").value).getTime() + 86400000 - 1 : null;
  const q = ($("#salesSearch").value || "").toLowerCase().trim();

  return sales
    .filter((s) => {
      const t = new Date(s.createdAt).getTime();
      if (from !== null && t < from) return false;
      if (to !== null && t > to) return false;
      if (!q) return true;
      const hay = `${s.customer || ""} ${s.payment} ${s.items.map((i) => i.name).join(" ")}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function renderSalesTable() {
  const tbody = $("#salesTbody");
  tbody.innerHTML = "";

  const filtered = getFilteredSales();

  for (const s of filtered) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${formatDateTime(s.createdAt)}</td>
      <td>${escapeHtml(s.customer || "-")}</td>
      <td>${escapeHtml(s.items.map((i) => `${i.qty}x ${i.name}`).join(", ").slice(0, 70))}</td>
      <td>${fmtBRL(s.total)}</td>
      <td>${fmtBRL(s.profit)}</td>
      <td>${escapeHtml(s.payment)}</td>
      <td style="text-align:right;"><button class="iconBtn" data-del-sale="${s.id}">Excluir</button></td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll("[data-del-sale]").forEach((b) => {
    b.addEventListener("click", async () => {
      const id = b.getAttribute("data-del-sale");
      if (!confirm("Excluir essa venda?")) return;

      await dbApi.del(dbApi.STORES.sales, id);
      setStatus("Venda excluída.", true);
      await refreshAll();
    });
  });
}

/* ---------- Livro Caixa ---------- */
async function addCash() {
  const type = $("#cashType").value;
  const desc = $("#cashDesc").value.trim();
  const value = parseMoney($("#cashValue").value);

  if (!desc) return alert("Descrição é obrigatória.");
  if (value <= 0) return alert("Valor precisa ser maior que zero.");

  await dbApi.put(dbApi.STORES.cash, {
    id: uid(),
    createdAt: nowISO(),
    type,
    desc,
    value,
    origin: "Manual",
  });

  $("#cashDesc").value = "";
  $("#cashValue").value = "";
  setStatus("Lançamento adicionado.", true);
  await refreshAll();
}

function getFilteredCash() {
  const from = $("#cashFrom").value ? new Date($("#cashFrom").value).getTime() : null;
  const to = $("#cashTo").value ? new Date($("#cashTo").value).getTime() + 86400000 - 1 : null;
  const q = ($("#cashSearch").value || "").toLowerCase().trim();

  return cash
    .filter((c) => {
      const t = new Date(c.createdAt).getTime();
      if (from !== null && t < from) return false;
      if (to !== null && t > to) return false;
      if (!q) return true;
      const hay = `${c.type} ${c.desc} ${c.origin || ""}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function renderCashTable() {
  const tbody = $("#cashTbody");
  tbody.innerHTML = "";

  const filtered = getFilteredCash();

  let inSum = 0,
    outSum = 0;

  for (const c of filtered) {
    if (c.type === "Entrada") inSum += Number(c.value || 0);
    else outSum += Number(c.value || 0);

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${formatDateTime(c.createdAt)}</td>
      <td>${escapeHtml(c.type)}</td>
      <td>${escapeHtml(c.desc)}</td>
      <td>${fmtBRL(c.value)}</td>
      <td>${escapeHtml(c.origin || "-")}</td>
      <td style="text-align:right;"><button class="iconBtn" data-del-cash="${c.id}">Excluir</button></td>
    `;
    tbody.appendChild(tr);
  }

  $("#cashIn").textContent = fmtBRL(inSum);
  $("#cashOut").textContent = fmtBRL(outSum);
  $("#cashBalance").textContent = fmtBRL(inSum - outSum);

  tbody.querySelectorAll("[data-del-cash]").forEach((b) => {
    b.addEventListener("click", async () => {
      const id = b.getAttribute("data-del-cash");
      if (!confirm("Excluir esse lançamento?")) return;

      await dbApi.del(dbApi.STORES.cash, id);
      setStatus("Lançamento excluído.", true);
      await refreshAll();
    });
  });
}

/* ---------- Relatórios ---------- */
function computeReport(fromISO, toISO) {
  const from = fromISO ? new Date(fromISO).getTime() : null;
  const to = toISO ? new Date(toISO).getTime() + 86400000 - 1 : null;

  const inPeriod = sales.filter((s) => {
    const t = new Date(s.createdAt).getTime();
    if (from !== null && t < from) return false;
    if (to !== null && t > to) return false;
    return true;
  });

  const revenue = inPeriod.reduce((a, s) => a + Number(s.total || 0), 0);
  const profit = inPeriod.reduce((a, s) => a + Number(s.profit || 0), 0);
  const count = inPeriod.length;
  const avg = count ? revenue / count : 0;

  // top produtos por receita
  const byProduct = new Map();
  for (const s of inPeriod) {
    for (const it of s.items) {
      const key = it.name;
      const prev = byProduct.get(key) || { name: key, revenue: 0, qty: 0, profit: 0 };
      prev.revenue += Number(it.total || 0);
      prev.qty += Number(it.qty || 0);
      prev.profit += Number(it.profit || 0);
      byProduct.set(key, prev);
    }
  }
  const top = Array.from(byProduct.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 10);

  // sugestão reposição (itens em alerta)
  const restock = products
    .filter((p) => Number(p.stock || 0) <= Number(p.minStock || 0))
    .map((p) => ({
      name: p.name,
      category: p.category || "Sem categoria",
      stock: Number(p.stock || 0),
      min: Number(p.minStock || 0),
      suggested: Math.max(0, Number(p.minStock || 0) - Number(p.stock || 0)),
      supplier: p.supplier || "",
    }))
    .sort((a, b) => a.stock - b.stock);

  return { inPeriod, revenue, profit, count, avg, top, restock };
}

function renderReports() {
  const from = $("#repFrom").value || $("#salesFrom").value;
  const to = $("#repTo").value || $("#salesTo").value;

  const rep = computeReport(from, to);

  $("#repRevenue").textContent = fmtBRL(rep.revenue);
  $("#repProfit").textContent = fmtBRL(rep.profit);
  $("#repCount").textContent = String(rep.count);
  $("#repAvg").textContent = fmtBRL(rep.avg);

  const topBox = $("#topProductsList");
  topBox.innerHTML = "";
  if (!rep.top.length) topBox.innerHTML = `<div class="hint">Sem dados no período.</div>`;
  rep.top.forEach((p) => {
    const div = document.createElement("div");
    div.className = "listItem";
    div.innerHTML = `
      <div>
        <strong>${escapeHtml(p.name)}</strong>
        <div class="muted">Qtd: ${p.qty} • Lucro: ${fmtBRL(p.profit)}</div>
      </div>
      <div style="text-align:right;">
        <div class="pill">Receita: ${fmtBRL(p.revenue)}</div>
      </div>
    `;
    topBox.appendChild(div);
  });

  const restockBox = $("#restockSuggestList");
  restockBox.innerHTML = "";
  if (!rep.restock.length) restockBox.innerHTML = `<div class="hint">Sem alertas de reposição.</div>`;
  rep.restock.forEach((r) => {
    const div = document.createElement("div");
    div.className = "listItem";
    div.innerHTML = `
      <div>
        <strong>${escapeHtml(r.name)}</strong>
        <div class="muted">${escapeHtml(r.category)} • Estoque: ${r.stock} • Alerta: ${r.min}${r.supplier ? " • Forn: " + escapeHtml(r.supplier) : ""}</div>
      </div>
      <div style="text-align:right;">
        <div class="pill low">Repor +${r.suggested}</div>
      </div>
    `;
    restockBox.appendChild(div);
  });

  setStatus("Relatórios atualizados.", true);
}

/* ---------- Exportação CSV ---------- */
function exportCsv(filename, rows) {
  const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const csv = rows.map((r) => r.map(esc).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function exportSalesCsv() {
  const rows = [["data", "cliente", "pagamento", "total", "lucro", "itens"]];
  for (const s of getFilteredSales().slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))) {
    rows.push([
      s.createdAt,
      s.customer || "",
      s.payment,
      s.total,
      s.profit,
      s.items.map((i) => `${i.qty}x ${i.name}`).join(" | "),
    ]);
  }
  exportCsv(`glamour-vendas-${toDateInput(new Date())}.csv`, rows);
  setStatus("CSV de vendas exportado.", true);
}

function exportCashCsv() {
  const rows = [["data", "tipo", "descricao", "valor", "origem"]];
  for (const c of getFilteredCash().slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))) {
    rows.push([c.createdAt, c.type, c.desc, c.value, c.origin || ""]);
  }
  exportCsv(`glamour-caixa-${toDateInput(new Date())}.csv`, rows);
  setStatus("CSV do caixa exportado.", true);
}

function exportReportCsv() {
  const from = $("#repFrom").value || $("#salesFrom").value;
  const to = $("#repTo").value || $("#salesTo").value;
  const rep = computeReport(from, to);

  const rows = [
    ["periodo_de", "periodo_ate", "receita", "lucro", "vendas", "ticket_medio"],
    [from || "", to || "", rep.revenue, rep.profit, rep.count, rep.avg],
    [],
    ["TOP PRODUTOS (por receita)"],
    ["produto", "quantidade", "receita", "lucro"],
  ];

  rep.top.forEach((p) => rows.push([p.name, p.qty, p.revenue, p.profit]));
  exportCsv(`glamour-relatorio-${toDateInput(new Date())}.csv`, rows);
  setStatus("CSV do relatório exportado.", true);
}

/* ---------- Backup / Restore ---------- */
async function doBackup() {
  const payload = {
    app: "Glamour Makeup",
    exportedAt: nowISO(),
    version: 2,
    data: { products, sales, cash },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `glamour-makeup-backup-${toDateInput(new Date())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setStatus("Backup gerado.", true);
}

async function doRestore(file) {
  const txt = await file.text();
  const payload = JSON.parse(txt);
  if (!payload?.data) return alert("Arquivo inválido.");

  if (!confirm("Restaurar backup? Isso sobrescreve os dados atuais.")) return;

  await dbApi.clear(dbApi.STORES.products);
  await dbApi.clear(dbApi.STORES.sales);
  await dbApi.clear(dbApi.STORES.cash);

  await dbApi.bulkPut(dbApi.STORES.products, payload.data.products || []);
  await dbApi.bulkPut(dbApi.STORES.sales, payload.data.sales || []);
  await dbApi.bulkPut(dbApi.STORES.cash, payload.data.cash || []);

  setStatus("Backup restaurado.", true);
  await refreshAll();
}

/* ---------- Estoque rápido (inventário) ---------- */
async function applyStockMove() {
  const sku = $("#stockSku").value.trim();
  const name = $("#stockName").value.trim();
  const qty = Number($("#stockQty").value || 0);
  const note = $("#stockNote").value.trim();

  if (!name) return alert("Nome do produto é obrigatório.");
  if (!Number.isFinite(qty) || qty === 0) return alert("Quantidade precisa ser diferente de zero.");

  const p =
    products.find((x) => x.name.toLowerCase() === name.toLowerCase()) ||
    (sku ? products.find((x) => (x.sku || "").toLowerCase() === sku.toLowerCase()) : null);

  if (!p) return alert("Produto não encontrado. Cadastre primeiro em Produtos.");

  p.stock = Math.max(0, Number(p.stock || 0) + qty);
  p.updatedAt = nowISO();

  await dbApi.put(dbApi.STORES.products, p);
  await dbApi.put(dbApi.STORES.stockMoves, {
    id: uid(),
    createdAt: nowISO(),
    productId: p.id,
    name: p.name,
    qty,
    note,
  });

  $("#stockSku").value = "";
  $("#stockName").value = "";
  $("#stockQty").value = "";
  $("#stockNote").value = "";

  setStatus("Estoque ajustado.", true);
  await refreshAll();
}

/* ---------- PDF (offline): imprimir e salvar como PDF ---------- */
function openPrintWindow(title, subtitle, rows, footerLines) {
  const safeTitle = escapeHtml(title);
  const safeSub = escapeHtml(subtitle || "");
  const head = rows?.head || [];
  const body = rows?.body || [];

  const htmlHead = `
  <style>
    body{ font-family: Arial, sans-serif; margin: 18px; color:#111; }
    .hdr{ display:flex; gap:12px; align-items:center; margin-bottom: 12px; }
    .logo{
      width:44px; height:44px; border-radius:14px;
      display:grid; place-items:center;
      font-weight:900; letter-spacing:.5px;
      color:#fff;
      background: linear-gradient(135deg, #d81b60, #8e24aa);
    }
    h1{ font-size: 18px; margin:0; }
    .sub{ color:#444; font-size: 12px; margin-top:4px; }
    .meta{ color:#555; font-size: 11px; margin: 10px 0 14px; }
    table{ width:100%; border-collapse: collapse; }
    th,td{ border-bottom: 1px solid #ddd; padding: 8px 6px; font-size: 11px; vertical-align: top; }
    th{ text-transform: uppercase; letter-spacing:.4px; font-size: 10px; color:#333; background:#fafafa; }
    .foot{ margin-top: 12px; font-size: 11px; color:#333; }
    .muted{ color:#666; }
  </style>
  `;

  const thead = `<tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>`;
  const tbody = body
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
    .join("");

  const foot = (footerLines || []).map((l) => `<div class="foot">${escapeHtml(l)}</div>`).join("");

  const html = `
  <!doctype html><html><head><meta charset="utf-8">${htmlHead}<title>${safeTitle}</title></head>
  <body>
    <div class="hdr">
      <div class="logo">G</div>
      <div>
        <h1>${safeTitle}</h1>
        <div class="sub">${safeSub}</div>
      </div>
    </div>
    <div class="meta">Gerado em: ${new Date().toLocaleString("pt-BR")} <span class="muted">• Glamour Makeup</span></div>
    <table>
      <thead>${thead}</thead>
      <tbody>${tbody || `<tr><td colspan="${head.length}">Sem dados.</td></tr>`}</tbody>
    </table>
    ${foot}
    <script>window.onload=()=>{ window.print(); };</script>
  </body></html>`;

  const w = window.open("", "_blank");
  if (!w) return alert("Pop-up bloqueado. Permita pop-ups para gerar PDF.");
  w.document.open();
  w.document.write(html);
  w.document.close();
}

function exportCashPdfPrint() {
  const filtered = getFilteredCash().slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  let inSum = 0, outSum = 0;
  for (const c of filtered) {
    if (c.type === "Entrada") inSum += Number(c.value || 0);
    else outSum += Number(c.value || 0);
  }

  const head = ["Data", "Tipo", "Descrição", "Valor", "Origem"];
  const body = filtered.map((c) => [
    formatDateTime(c.createdAt),
    c.type,
    c.desc,
    fmtBRL(c.value),
    c.origin || "-",
  ]);

  const periodo = `Período: ${$("#cashFrom").value || "—"} até ${$("#cashTo").value || "—"} | Busca: ${$("#cashSearch").value || "—"}`;

  openPrintWindow(
    "Livro Caixa",
    periodo,
    { head, body },
    [`Entradas: ${fmtBRL(inSum)}   •   Saídas: ${fmtBRL(outSum)}   •   Saldo: ${fmtBRL(inSum - outSum)}`]
  );

  setStatus("PDF do caixa aberto (Imprimir/Salvar como PDF).", true);
}

function exportSalesPdfPrint() {
  const filtered = getFilteredSales().slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const head = ["Data", "Cliente", "Pagamento", "Total", "Lucro", "Itens"];

  const body = filtered.map((s) => [
    formatDateTime(s.createdAt),
    s.customer || "-",
    s.payment,
    fmtBRL(s.total),
    fmtBRL(s.profit),
    s.items.map((i) => `${i.qty}x ${i.name}`).join(", "),
  ]);

  const periodo = `Período: ${$("#salesFrom").value || "—"} até ${$("#salesTo").value || "—"} | Busca: ${$("#salesSearch").value || "—"}`;
  const revenue = filtered.reduce((a, s) => a + Number(s.total || 0), 0);
  const profit = filtered.reduce((a, s) => a + Number(s.profit || 0), 0);

  openPrintWindow(
    "Diário de Vendas",
    periodo,
    { head, body },
    [`Vendas: ${filtered.length}   •   Receita: ${fmtBRL(revenue)}   •   Lucro: ${fmtBRL(profit)}`]
  );

  setStatus("PDF de vendas aberto (Imprimir/Salvar como PDF).", true);
}

function exportReportPdfPrint() {
  const from = $("#repFrom").value || $("#salesFrom").value;
  const to = $("#repTo").value || $("#salesTo").value;
  const rep = computeReport(from, to);

  const head = ["Métrica", "Valor"];
  const body = [
    ["Período", `${from || "—"} até ${to || "—"}`],
    ["Receita", fmtBRL(rep.revenue)],
    ["Lucro", fmtBRL(rep.profit)],
    ["Nº de vendas", String(rep.count)],
    ["Ticket médio", fmtBRL(rep.avg)],
  ];

  const topHead = ["Top produtos", "Qtd", "Receita", "Lucro"];
  const topBody = rep.top.map((p) => [p.name, String(p.qty), fmtBRL(p.revenue), fmtBRL(p.profit)]);

  // Uma página “resumo + top”
  openPrintWindow(
    "Relatório (Resumo)",
    `Período: ${from || "—"} até ${to || "—"}`,
    { head, body },
    ["(Dica) Para imprimir TOP PRODUTOS, use a segunda janela que abre agora."]
  );

  setTimeout(() => {
    openPrintWindow(
      "Relatório (Top Produtos)",
      `Período: ${from || "—"} até ${to || "—"}`,
      { head: topHead, body: topBody },
      []
    );
  }, 300);

  setStatus("PDF do relatório aberto (Imprimir/Salvar como PDF).", true);
}

/* ---------- util: lista de reposição TXT ---------- */
function exportPurchaseListTxt() {
  const lows = products
    .filter((p) => Number(p.stock || 0) <= Number(p.minStock || 0))
    .sort((a, b) => Number(a.stock || 0) - Number(b.stock || 0));

  const lines = [];
  lines.push("GLAMOUR MAKEUP • LISTA DE REPOSIÇÃO");
  lines.push("Gerado em: " + new Date().toLocaleString("pt-BR"));
  lines.push("");

  if (!lows.length) lines.push("Sem itens em alerta.");
  for (const p of lows) {
    const need = Math.max(0, Number(p.minStock || 0) - Number(p.stock || 0));
    lines.push(
      `- ${p.name} (${p.category || "Sem categoria"}) • Estoque: ${p.stock} • Repor: +${need}${p.supplier ? " • Forn: " + p.supplier : ""}`
    );
  }

  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `glamour-reposicao-${toDateInput(new Date())}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();

  setStatus("Lista de reposição gerada.", true);
}

/* ---------- navegação ---------- */
function setTab(name) {
  $$(".navItem").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab").forEach((t) => t.classList.remove("show"));
  $(`#tab-${name}`).classList.add("show");

  if (name === "dashboard") renderDashboard();
}

/* ---------- eventos ---------- */
function bind() {
  $$(".navItem").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

  // Produtos
  $("#btnNewProduct").addEventListener("click", () => openProductModal(null));
  $("#btnSaveProduct").addEventListener("click", saveProduct);
  $("#btnDeleteProduct").addEventListener("click", deleteProduct);
  $("#searchProduct").addEventListener("input", renderProducts);

  // Estoque rápido
  $("#btnApplyStock").addEventListener("click", applyStockMove);

  // Reposição
  $("#searchLow").addEventListener("input", renderLowStock);
  $("#btnCreatePurchaseList").addEventListener("click", exportPurchaseListTxt);

  // Vendas (carrinho)
  $("#btnAddItem").addEventListener("click", addItemToSale);
  $("#btnSaveSale").addEventListener("click", saveSale);
  $("#btnClearSale").addEventListener("click", clearSale);
  $("#btnQuickAddSale").addEventListener("click", () => setTab("vendas"));

  // Diário vendas filtros + export
  $("#salesFrom").addEventListener("change", renderSalesTable);
  $("#salesTo").addEventListener("change", renderSalesTable);
  $("#salesSearch").addEventListener("input", renderSalesTable);
  $("#btnExportSalesCsv").addEventListener("click", exportSalesCsv);
  $("#btnExportSalesPdf").addEventListener("click", exportSalesPdfPrint);

  // Caixa
  $("#btnAddCash").addEventListener("click", addCash);
  $("#cashFrom").addEventListener("change", renderCashTable);
  $("#cashTo").addEventListener("change", renderCashTable);
  $("#cashSearch").addEventListener("input", renderCashTable);
  $("#btnExportCashCsv").addEventListener("click", exportCashCsv);
  $("#btnExportCashPdf").addEventListener("click", exportCashPdfPrint);

  // Relatórios
  $("#btnRunReports").addEventListener("click", renderReports);
  $("#btnExportReportCsv").addEventListener("click", exportReportCsv);
  $("#btnExportReportPdf").addEventListener("click", exportReportPdfPrint);

  // Backup/Restore
  $("#btnBackup").addEventListener("click", doBackup);
  $("#restoreFile").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      await doRestore(f);
    } catch {
      alert("Falha ao restaurar backup.");
      setStatus("Erro no restore.", false);
    } finally {
      e.target.value = "";
    }
  });

  // Install prompt
  let deferredPrompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $("#btnInstall").hidden = false;
  });
  $("#btnInstall").addEventListener("click", async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    $("#btnInstall").hidden = true;
  });
}

function initDates() {
  const today = new Date();
  const from = new Date(today.getFullYear(), today.getMonth(), 1);

  $("#salesFrom").value = toDateInput(from);
  $("#salesTo").value = toDateInput(today);

  $("#cashFrom").value = toDateInput(from);
  $("#cashTo").value = toDateInput(today);

  $("#repFrom").value = toDateInput(from);
  $("#repTo").value = toDateInput(today);
}

/* ---------- refresh geral ---------- */
async function refreshAll() {
  setStatus("Carregando…", true);

  products = await dbApi.getAll(dbApi.STORES.products);
  sales = await dbApi.getAll(dbApi.STORES.sales);
  cash = await dbApi.getAll(dbApi.STORES.cash);

  $("#dbInfo").textContent = `Produtos: ${products.length} • Vendas: ${sales.length} • Caixa: ${cash.length}`;

  refreshDatalist();
  renderProducts();
  renderSalesTable();
  renderCashTable();
  renderDashboard();

  setStatus("Pronto", true);
}

async function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./sw.js");
  } catch {
    // silencioso
  }
}

/* ---------- boot ---------- */
(async function () {
  bind();
  initDates();
  await registerSW();
  await refreshAll();
  setTab("dashboard");
})();
