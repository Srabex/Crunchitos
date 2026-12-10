// Ciudad del PDF "Emprende con Crunchitos" (10 dic 2026). ?c=gdl → precios de Guadalajara (público sugerido $45);
// sin parámetro → Chihuahua (público $55). Pone una etiqueta con la ciudad arriba a la izquierda para no confundirlas.
(function () {
  var gdl = /[?&]c=gdl\b/.test(location.search);
  var st = document.createElement("style");
  st.textContent = ".ciudad-tag{position:absolute;top:18px;left:18px;z-index:9;background:#3B2216;color:#ECBE48;font:700 15px Poppins,sans-serif;letter-spacing:3px;padding:7px 16px 6px;border-radius:999px;box-shadow:0 4px 0 rgba(59,34,22,.25)}";
  document.head.appendChild(st);
  var tag = document.createElement("div"); tag.className = "ciudad-tag";
  tag.textContent = "📍 " + (gdl ? "GUADALAJARA" : "CHIHUAHUA");
  document.body.appendChild(tag);
  if (!gdl) return;
  var R = [
    ["$13.33 por bolsa", "$8.89 por bolsa"], ["$16.54 por bolsa", "$11.15 por bolsa"], ["$16.50 por bolsa", "$11.15 por bolsa"],
    ["$13 por bolsa", "$8.89 por bolsa"], ["$15 por bolsa", "$10.33 por bolsa"],
    ["$1,500", "$1,300"], ["$3,000", "$2,600"], ["$5,000", "$4,400"],
    ["$1,980", "$1,620"], ["$4,125", "$3,375"], ["$7,150", "$5,850"],
    ["$1,125", "$775"], ["$2,150", "$1,450"], ["$480", "$320"],
    ["$41.67", "$36.11"], ["$40.00", "$34.67"], ["$38.46", "$33.85"], ["$55", "$45"]
  ];
  var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), n, nodos = [];
  while ((n = w.nextNode())) nodos.push(n);
  nodos.forEach(function (t) {
    var s = t.nodeValue, o = s;
    R.forEach(function (r) { s = s.split(r[0]).join("\u0000" + R.indexOf(r) + "\u0000"); });
    s = s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return R[+i][1]; });
    if (s !== o) t.nodeValue = s;
  });
  // WhatsApp de Guadalajara (el mismo de las etiquetas de GDL): así se distingue del PDF de Chihuahua. Va en la línea
  // de abajo del botón (sin agregar altura, para que no se salga el pie de la hoja).
  st.textContent += ".kitl .tel{color:#1F9D55;font-weight:700;text-decoration:none}";
  var WA = "https://wa.me/523317608242?text=" + encodeURIComponent("Hola, quiero información de los paquetes de Crunchitos en Guadalajara");
  document.querySelectorAll(".kitl").forEach(function (k) {
    k.innerHTML = '📲 WhatsApp Guadalajara: <a class="tel" href="' + WA + '">33 1760 8242</a> · Material: <a href="https://crunchitos.mx/kit">crunchitos.mx/kit</a> · Resurte: <a href="https://crunchitos.mx/pedido">crunchitos.mx/pedido</a>';
  });
  document.querySelectorAll('a[href^="https://crunchitos.mx/"]').forEach(function (a) {
    if (/\/(paquete|pedido|kit)$/.test(a.getAttribute("href"))) a.href = a.getAttribute("href") + "?ciudad=guadalajara";
  });
})();
