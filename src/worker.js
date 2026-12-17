// Crunchitos — servidor (Cloudflare Worker, sin dependencias).
// Sirve la página pública (carpeta public/) y la API del panel (/api/...).
// Base de datos: Cloudflare D1 (binding DB). Correos: Resend.

const DUENO = "srab17.6@gmail.com"; // Sebas: siempre entra y es el único que maneja el equipo.
const VICTOR = "victor.hernandez.lider@gmail.com"; // pagó la mercancía hasta el 5 dic 2026
const COOKIE = "crunchitos_sesion";
const DIAS_SESION = 30;
const MINUTOS_CODIGO = 10;
const MAX_INTENTOS = 5;
const DOMINIO = "crunchitos.mx";

const AJUSTES_INICIALES = {
  costo: 30,
  precios: [
    { nombre: "Costo / socio", valor: 30 },
    { nombre: "Paquete Mayorista", valor: 38.46 },
    { nombre: "Paquete Emprendedor", valor: 40 },
    { nombre: "Paquete Inicial", valor: 41.67 },
    { nombre: "Consigna", valor: 45 },
    { nombre: "Público / domicilio", valor: 55 },
  ],
  whatsapp: "526144050022",
  stockBajo: 3,
  minimo: 10, // bolsas mínimas para pedido a domicilio desde la página
};

// Los sabores (12 desde que se agregó plátano natural). El id coincide con la imagen /img/etiquetas/<id>.webp
const PRODUCTOS = [
  ["jicama-limon", "jicama", "Jícama", "limón y sal", "#D1A383"],
  ["jicama-chile", "jicama", "Jícama", "con chile", "#D0936E"],
  ["jicama-habanero", "jicama", "Jícama", "habanero y miel", "#CFA481"],
  ["jicama-esquite", "jicama", "Jícama", "esquite", "#D4A27B"],
  ["jicama-rancherito", "jicama", "Jícama", "rancherito", "#D09471"],
  ["pepino-limon", "pepino", "Pepino", "limón y sal", "#82A85B"],
  ["pepino-adobado", "pepino", "Pepino", "adobado", "#91B25B"],
  ["camote-limon", "camote", "Camote", "limón y sal", "#C2875D"],
  ["camote-adobado", "camote", "Camote", "adobado", "#C88A5F"],
  ["platano-natural", "platano", "Plátano", "natural", "#EEC14A"],
  ["platano-sal", "platano", "Plátano", "con sal", "#ECBE48"],
  ["platano-canela", "platano", "Plátano", "azúcar y canela", "#F2C54C"],
];

// Inventario real al 20 nov 2026: [id, llegaron, vendidas a $40, tomadas por Sebas]
const SEMILLA = [
  ["jicama-limon", 8, 0, 0],
  ["jicama-chile", 10, 0, 0],
  ["jicama-habanero", 10, 1, 0],
  ["jicama-esquite", 7, 0, 0],
  ["jicama-rancherito", 10, 0, 0],
  ["pepino-limon", 8, 1, 1],
  ["pepino-adobado", 9, 0, 0],
  ["camote-limon", 10, 0, 1],
  ["camote-adobado", 11, 2, 0],
  ["platano-canela", 8, 1, 0],
  ["platano-natural", 9, 1, 0], // se registró como "con sal" por error; era natural
];

const TIPOS = ["entrada", "venta", "tomada", "merma", "consigna", "devolucion", "apartado"];
const CATEGORIAS = ["etiquetas", "envio", "gasolina", "empaque", "publicidad", "otro"];

// Acceso inicial del equipo (se agrega una sola vez; después se maneja en Ajustes → Equipo).
const EQUIPO_INICIAL = [["paolardzmq@gmail.com", "Pao"]];

// ————————————————————————— utilidades

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}
const error = (msg, status = 400) => json({ ok: false, error: msg }, status);

async function hmac(env, texto) {
  const s = env.SESSION_SECRET;
  if (!s || s.length < 16) throw new Error("Falta configurar SESSION_SECRET en Cloudflare.");
  const key = await crypto.subtle.importKey("raw", enc.encode(s), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(texto)));
}

function igual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const limpiarCorreo = (e) => String(e ?? "").trim().toLowerCase();
const texto = (v, max = 120) => String(v ?? "").trim().slice(0, max);
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f);

function hoyChihuahua() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chihuahua" }).format(new Date());
}

function leerCookie(req, nombre) {
  const c = req.headers.get("cookie") || "";
  for (const parte of c.split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nombre) return v.join("=");
  }
  return null;
}

// ————————————————————————— base de datos

let listo = false;
async function db(env) {
  if (!env.DB) throw new Error("Falta conectar la base de datos (DB) en Cloudflare.");
  if (listo) return env.DB;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS productos (
      id TEXT PRIMARY KEY, base TEXT NOT NULL, nombre_base TEXT NOT NULL, sabor TEXT NOT NULL,
      color TEXT, orden INTEGER NOT NULL DEFAULT 0, activo INTEGER NOT NULL DEFAULT 1)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS movimientos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, grupo TEXT NOT NULL, tipo TEXT NOT NULL,
      producto_id TEXT NOT NULL, cantidad INTEGER NOT NULL, precio REAL NOT NULL DEFAULT 0,
      cliente TEXT NOT NULL DEFAULT '', nota TEXT NOT NULL DEFAULT '', quien TEXT NOT NULL DEFAULT '',
      fecha TEXT NOT NULL, creado INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS mov_grupo ON movimientos (grupo)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meta (llave TEXT PRIMARY KEY, valor TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS gastos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT NOT NULL, categoria TEXT NOT NULL, concepto TEXT NOT NULL DEFAULT '',
      monto REAL NOT NULL, pago TEXT NOT NULL DEFAULT '', nota TEXT NOT NULL DEFAULT '', quien TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS equipo (email TEXT PRIMARY KEY, nombre TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS codigos (
      email TEXT PRIMARY KEY, hash TEXT NOT NULL, intentos INTEGER NOT NULL DEFAULT 0,
      expira INTEGER NOT NULL, creado INTEGER NOT NULL)`),
  ]);
  const sem = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'semilla'").first();
  if (!sem) await sembrar(env.DB);
  const mig = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_consigna'").first();
  if (!mig) {
    try { await env.DB.prepare("ALTER TABLE movimientos ADD COLUMN consigna INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* ya existe */ }
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_consigna', '1')").run();
  }
  // Anticipo de un apartado (lo que ya dio la persona). Se guarda en la primera fila del grupo.
  const migA = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_anticipo'").first();
  if (!migA) {
    try { await env.DB.prepare("ALTER TABLE movimientos ADD COLUMN anticipo REAL NOT NULL DEFAULT 0").run(); } catch (e) { /* ya existe */ }
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_anticipo', '1')").run();
  }
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS remisiones (
    grupo TEXT PRIMARY KEY, telefono TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL,
    confirmado INTEGER NOT NULL DEFAULT 0, confirmado_por TEXT NOT NULL DEFAULT '', firma TEXT NOT NULL DEFAULT '')`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS puntos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL, direccion TEXT NOT NULL DEFAULT '',
    mapa TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL)`).run();
  const pto = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'puntos_v1'").first();
  if (!pto) {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO puntos (nombre, direccion, mapa, creado) VALUES (?, ?, ?, ?)")
        .bind("Tortillería y Abarrotes De Jesús", "C. Egipto 2619, Col. Álamos", "https://maps.app.goo.gl/R9cFxqED6UNFnapt5", Date.now()),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('puntos_v1', '1')"),
    ]);
  }
  const ptoF = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'puntos_foto_v1'").first();
  if (!ptoF) {
    try { await env.DB.prepare("ALTER TABLE puntos ADD COLUMN foto TEXT NOT NULL DEFAULT ''").run(); } catch (e) { /* ya existe */ }
    await env.DB.batch([
      env.DB.prepare("UPDATE puntos SET foto = '/img/puntos/de-jesus.webp' WHERE mapa = 'https://maps.app.goo.gl/R9cFxqED6UNFnapt5' AND foto = ''"),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('puntos_foto_v1', '1')"),
    ]);
  }
  // 21 nov 2026: todo lo que llegó de plátano era natural (no hubo con sal). Se corrige una sola vez.
  const fixP = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'fix_platano_sal_v1'").first();
  if (!fixP) {
    await env.DB.batch([
      env.DB.prepare("UPDATE movimientos SET producto_id = 'platano-natural' WHERE producto_id = 'platano-sal'"),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('fix_platano_sal_v1', '1')"),
    ]);
  }
  // 22 nov 2026: Víctor entra al panel (una sola vez; si Sebas lo quita después, no regresa solo).
  const eqV = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'equipo_victor_v1'").first();
  if (!eqV) {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO equipo (email, nombre, creado) VALUES (?, ?, ?)").bind("victor.hernandez.lider@gmail.com", "Víctor", Date.now()),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('equipo_victor_v1', '1')"),
    ]);
  }
  const eq = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'equipo_inicial_v1'").first();
  if (!eq) {
    await env.DB.batch([
      ...EQUIPO_INICIAL.map(([email, nombre]) =>
        env.DB.prepare("INSERT OR IGNORE INTO equipo (email, nombre, creado) VALUES (?, ?, ?)").bind(email, nombre, Date.now())),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('equipo_inicial_v1', '1')"),
    ]);
  }
  // 25 nov 2026: los gastos que ya había se pagaron de la caja (lo dijo Sebas).
  const gc = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'gastos_caja_v1'").first();
  if (!gc) {
    await env.DB.batch([
      env.DB.prepare("UPDATE gastos SET pago = 'caja'"),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('gastos_caja_v1', '1')"),
    ]);
  }
  // 23 nov 2026: precios de los paquetes para emprendedores ($1,500/36, $3,000/75, $5,000/130), consigna $45 y público/domicilio $55 (solo si los precios siguen siendo los de fábrica).
  const pv2 = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'precios_v2'").first();
  if (!pv2) {
    const f = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'ajustes'").first();
    let a = {};
    try { a = f ? JSON.parse(f.valor) : {}; } catch {}
    const viejos = JSON.stringify((a.precios || []).map((x) => x.valor)) === "[30,40,50]";
    const st = [env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('precios_v2', '1')")];
    if (f && viejos) {
      a.precios = AJUSTES_INICIALES.precios;
      if (a.minimo === undefined) a.minimo = AJUSTES_INICIALES.minimo;
      st.unshift(env.DB.prepare("UPDATE meta SET valor = ? WHERE llave = 'ajustes'").bind(JSON.stringify(a)));
    }
    await env.DB.batch(st);
  }
  // 26 nov 2026: varias ciudades (Chihuahua y Guadalajara). Todo lo anterior queda en Chihuahua.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ciudades (id TEXT PRIMARY KEY, nombre TEXT NOT NULL,
    whatsapp TEXT NOT NULL DEFAULT '', orden INTEGER NOT NULL DEFAULT 0, creado INTEGER NOT NULL, publica INTEGER NOT NULL DEFAULT 1)`).run();
  try { await env.DB.prepare("ALTER TABLE ciudades ADD COLUMN publica INTEGER NOT NULL DEFAULT 1").run(); } catch (e) { /* ya existe */ }
  const cv1 = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'ciudades_v1'").first();
  if (!cv1) {
    for (const t of ["movimientos", "gastos", "puntos", "equipo"]) {
      try { await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ciudad TEXT NOT NULL DEFAULT 'chihuahua'`).run(); } catch (e) { /* ya existe */ }
    }
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO ciudades (id, nombre, whatsapp, orden, creado) VALUES ('chihuahua', 'Chihuahua', '526144050022', 0, ?)").bind(Date.now()),
      env.DB.prepare("INSERT OR IGNORE INTO ciudades (id, nombre, whatsapp, orden, creado, publica) VALUES ('guadalajara', 'Guadalajara', '523317608242', 1, ?, 0)").bind(Date.now()),
      env.DB.prepare("UPDATE equipo SET ciudad = 'guadalajara' WHERE email = 'paolardzmq@gmail.com'"),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('ciudades_v1', '1')"),
    ]);
  }
  // Abonos: dinero que entra por una tienda a consigna (lo que paga la tienda o lo que sus clientes le transfieren directo a Sebas).
  // La cuenta de cada tienda = vendido a precio de consigna − abonos. abonos.grupo liga el abono al cobro que lo creó.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS abonos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tienda TEXT NOT NULL, monto REAL NOT NULL, fecha TEXT NOT NULL,
    nota TEXT NOT NULL DEFAULT '', quien TEXT NOT NULL DEFAULT '', grupo TEXT NOT NULL DEFAULT '',
    ciudad TEXT NOT NULL DEFAULT 'chihuahua', creado INTEGER NOT NULL)`).run();
  const ab1 = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'abonos_v1'").first();
  if (!ab1) {
    // Los cobros de consigna que ya existían se toman como pagados el mismo día (así la caja no cambia).
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO abonos (tienda, monto, fecha, nota, quien, grupo, ciudad, creado)
        SELECT cliente, SUM(cantidad * precio), MIN(fecha), 'Pago al cobrar', MIN(quien), grupo, MIN(ciudad), MIN(creado)
        FROM movimientos WHERE tipo = 'venta' AND consigna = 1 GROUP BY grupo HAVING SUM(cantidad * precio) > 0`),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('abonos_v1', '1')"),
    ]);
  }
  // Quién cobró cada pago (quién tiene el dinero). Vacío = el que lo registró.
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_abono_cobro'").first())) {
    try { await env.DB.prepare("ALTER TABLE abonos ADD COLUMN cobro TEXT NOT NULL DEFAULT ''").run(); } catch (e) { /* ya existe */ }
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_abono_cobro', '1')").run();
  }
  // Forma de pago del abono ('efectivo' | 'transferencia' a la cuenta de Crunchitos; '' = de antes, sin dato) y comprobante (foto).
  // Lo que entra por transferencia queda en "Cuenta Crunchitos" en ¿Quién tiene el dinero? (8 dic 2026).
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_abono_metodo'").first())) {
    try { await env.DB.prepare("ALTER TABLE abonos ADD COLUMN metodo TEXT NOT NULL DEFAULT ''").run(); } catch (e) { /* ya existe */ }
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS comprobantes (abono_id INTEGER PRIMARY KEY, img TEXT NOT NULL, quien TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL)").run();
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_abono_metodo', '1')").run();
  }
  // Apartado "sobre pedido" (9 dic 2026): ya se vendió/pagó pero la mercancía no ha llegado; no resta de bodega hasta "Ya llegó".
  // Forma de pago del anticipo (antmetodo) y su comprobante (comprobantes_ap, por grupo).
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_porllegar'").first())) {
    try { await env.DB.prepare("ALTER TABLE movimientos ADD COLUMN porllegar INTEGER NOT NULL DEFAULT 0").run(); } catch (e) {}
    try { await env.DB.prepare("ALTER TABLE movimientos ADD COLUMN antmetodo TEXT NOT NULL DEFAULT ''").run(); } catch (e) {}
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS comprobantes_ap (grupo TEXT PRIMARY KEY, img TEXT NOT NULL, quien TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL)").run();
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_porllegar', '1')").run();
  }
  // Venta de Miriam Torres (17 dic 2026, Paquete Inicial) fue transferencia a la cuenta de Crunchitos.
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'fix_miriam_17dic'").first())) {
    await env.DB.prepare("UPDATE movimientos SET antmetodo = 'transferencia' WHERE tipo = 'venta' AND consigna = 0 AND cliente = 'Miriam Torres' AND fecha = '2026-12-17'").run();
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('fix_miriam_17dic', '1')").run();
  }
  // Comprobante de las entregas de dinero (ej. depósito de Sebas a la Cuenta Crunchitos), 9 dic 2026.
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_ent_comp'").first())) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS comprobantes_en (entrega_id INTEGER PRIMARY KEY, img TEXT NOT NULL, quien TEXT NOT NULL DEFAULT '', creado INTEGER NOT NULL)").run();
    await env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_ent_comp', '1')").run();
  }
  // Quién pagó la mercancía (solo entradas): 'caja' o el correo de quien la pagó de su bolsa (inversión que se le debe).
  // Todo lo que llegó antes del 5 dic 2026 lo pagó Víctor (decisión de Sebas).
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_entrada_pago'").first())) {
    try { await env.DB.prepare("ALTER TABLE movimientos ADD COLUMN pago TEXT NOT NULL DEFAULT ''").run(); } catch (e) { /* ya existe */ }
    await env.DB.batch([
      env.DB.prepare("UPDATE movimientos SET pago = ? WHERE tipo = 'entrada'").bind(VICTOR),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_entrada_pago', '1')"),
    ]);
  }
  // 13 dic 2026 (Sebas): Guadalajara ya sale en la página como sede, con el WhatsApp de las etiquetas de GDL (33 1760 8242).
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_gdl_publica'").first())) {
    await env.DB.batch([
      env.DB.prepare("UPDATE ciudades SET publica = 1 WHERE id = 'guadalajara'"),
      env.DB.prepare("UPDATE ciudades SET whatsapp = '523317608242' WHERE id = 'guadalajara' AND whatsapp = ''"),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_gdl_publica', '1')"),
    ]);
  }
  // 7 dic 2026: WhatsApp nuevo solo de Crunchitos (614 405 0022) en vez del de Sebas.
  if (!(await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'mig_wa_crunchitos'").first())) {
    const fa = await env.DB.prepare("SELECT valor FROM meta WHERE llave = 'ajustes'").first();
    const st = [
      env.DB.prepare("UPDATE ciudades SET whatsapp = '526144050022' WHERE id = 'chihuahua' AND whatsapp = '526142355166'"),
      env.DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('mig_wa_crunchitos', '1')"),
    ];
    if (fa) {
      const a = JSON.parse(fa.valor || "{}");
      if (!a.whatsapp || a.whatsapp === "526142355166") { a.whatsapp = "526144050022"; st.unshift(env.DB.prepare("UPDATE meta SET valor = ? WHERE llave = 'ajustes'").bind(JSON.stringify(a))); }
    }
    await env.DB.batch(st);
  }
  // Dinero que se le regresa a quien invirtió (baja lo que se le debe y sale de quien tenía el dinero).
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS reembolsos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT NOT NULL, de TEXT NOT NULL, monto REAL NOT NULL, fecha TEXT NOT NULL,
    nota TEXT NOT NULL DEFAULT '', quien TEXT NOT NULL DEFAULT '', ciudad TEXT NOT NULL DEFAULT 'chihuahua', creado INTEGER NOT NULL)`).run();
  // Entregas de dinero entre el equipo (Pao cobra y le entrega a Sebas). No cambian la caja, solo "¿Quién tiene el dinero?".
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS entregas (
    id INTEGER PRIMARY KEY AUTOINCREMENT, de TEXT NOT NULL, a TEXT NOT NULL, monto REAL NOT NULL, fecha TEXT NOT NULL,
    nota TEXT NOT NULL DEFAULT '', quien TEXT NOT NULL DEFAULT '', ciudad TEXT NOT NULL DEFAULT 'chihuahua', creado INTEGER NOT NULL)`).run();
  await arreglarTortilleria28(env.DB);
  await arreglarTortilleria3dic(env.DB);
  // Sabores nuevos (p. ej. plátano natural) entran solos a una base que ya existía, con su orden.
  await env.DB.batch(PRODUCTOS.flatMap(([id, base, nb, sabor, color], i) => [
    env.DB.prepare("INSERT OR IGNORE INTO productos (id, base, nombre_base, sabor, color, orden) VALUES (?,?,?,?,?,?)").bind(id, base, nb, sabor, color, i),
    env.DB.prepare("UPDATE productos SET orden = ? WHERE id = ?").bind(i, id),
  ]));
  listo = true;
  return env.DB;
}

async function sembrar(D) {
  const ahora = Date.now();
  const st = [];
  PRODUCTOS.forEach(([id, base, nb, sabor, color], i) =>
    st.push(D.prepare("INSERT OR IGNORE INTO productos (id, base, nombre_base, sabor, color, orden) VALUES (?,?,?,?,?,?)")
      .bind(id, base, nb, sabor, color, i)));
  const ins = (grupo, tipo, pid, cant, precio, nota) =>
    D.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado)
      VALUES (?,?,?,?,?,'',?,?, '2026-11-20', ?)`).bind(grupo, tipo, pid, cant, precio, nota, DUENO, ahora);
  for (const [id, llegaron, vendidas, tomadas] of SEMILLA) {
    st.push(ins("g-inicial-entrada", "entrada", id, llegaron, 30, "Primer envío de la fábrica"));
    if (vendidas) st.push(ins("g-inicial-venta", "venta", id, vendidas, 40, "Primera venta (6 bolsas, $240)"));
    if (tomadas) st.push(ins("g-inicial-tomadas", "tomada", id, tomadas, 0, "Las que agarró Sebas"));
  }
  st.push(D.prepare("INSERT OR IGNORE INTO meta (llave, valor) VALUES ('ajustes', ?)").bind(JSON.stringify(AJUSTES_INICIALES)));
  st.push(D.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('semilla', '1')"));
  await D.batch(st);
}

async function ajustes(D) {
  const f = await D.prepare("SELECT valor FROM meta WHERE llave = 'ajustes'").first();
  try {
    return { ...AJUSTES_INICIALES, ...(f ? JSON.parse(f.valor) : {}) };
  } catch {
    return { ...AJUSTES_INICIALES };
  }
}

async function permitidos(D) {
  const { results } = await D.prepare("SELECT email FROM equipo").all();
  return new Set([DUENO, ...results.map((r) => r.email)]);
}

// ————————————————————————— sesión

async function sesion(req, env, D) {
  // Cookie normal; si el navegador no la guarda (navegador de WhatsApp, cookies bloqueadas), el panel manda el mismo valor en x-sesion.
  const valor = leerCookie(req, COOKIE) || req.headers.get("x-sesion") || "";
  if (!valor) return null;
  const m = /^(.+)\.(\d+)\.([0-9a-f]{64})$/.exec(valor);
  if (!m) return null;
  let email;
  try {
    email = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const expira = Number(m[2]);
  if (!Number.isFinite(expira) || expira < Date.now()) return null;
  if (!igual(await hmac(env, `${email}.${expira}`), m[3])) return null;
  if (!(await permitidos(D)).has(email)) return null;
  return email;
}

async function pedirCodigo(env, D, body) {
  const email = limpiarCorreo(body.email);
  if (!(await permitidos(D)).has(email)) return error("Ese correo no tiene acceso al panel.", 403);
  const ahora = Date.now();
  const previo = await D.prepare("SELECT creado FROM codigos WHERE email = ?").bind(email).first();
  if (previo && ahora - previo.creado < 45_000) return error("Ya te mandamos un código. Espera un momento antes de pedir otro.", 429);

  const codigo = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  await D.prepare(`INSERT INTO codigos (email, hash, intentos, expira, creado) VALUES (?, ?, 0, ?, ?)
      ON CONFLICT(email) DO UPDATE SET hash = excluded.hash, intentos = 0, expira = excluded.expira, creado = excluded.creado`)
    .bind(email, await hmac(env, `${email}:${codigo}`), ahora + MINUTOS_CODIGO * 60_000, ahora).run();

  if (env.MODO_PRUEBA === "1") return json({ ok: true, prueba: codigo });
  if (!env.RESEND_API_KEY) return error("Falta configurar el envío de correos (RESEND_API_KEY).", 500);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.EMAIL_FROM || "Crunchitos <crunchitos@asesorsebas.com>",
      to: [email],
      subject: `Tu código de Crunchitos: ${codigo}`,
      text: `Tu código para entrar al panel de Crunchitos es ${codigo}. Vence en ${MINUTOS_CODIGO} minutos. Si no lo pediste, ignora este correo.`,
      html: `<div style="background:#ECBE48;padding:32px 16px;font-family:Helvetica,Arial,sans-serif">
  <div style="max-width:420px;margin:0 auto;background:#FFF6E6;border-radius:24px;padding:32px;text-align:center;color:#3B2216">
    <div style="font-size:28px;font-weight:bold">Crunchitos</div>
    <p style="font-size:15px;margin:20px 0 8px">Tu código para entrar al panel:</p>
    <div style="font-size:38px;letter-spacing:10px;font-weight:bold;margin:8px 0 16px">${codigo}</div>
    <p style="font-size:12px;margin:0;opacity:.75">Vence en ${MINUTOS_CODIGO} minutos. Si no lo pediste, ignora este correo.</p>
  </div></div>`,
    }),
  });
  if (!res.ok) {
    console.error("Resend:", res.status, await res.text().catch(() => ""));
    return error("No se pudo enviar el correo. Intenta de nuevo en un momento.", 502);
  }
  return json({ ok: true });
}

async function verificar(env, D, body) {
  const email = limpiarCorreo(body.email);
  const codigo = String(body.codigo ?? "").replace(/\D/g, "");
  if (!(await permitidos(D)).has(email)) return error("Ese correo no tiene acceso.", 403);
  const f = await D.prepare("SELECT hash, intentos, expira FROM codigos WHERE email = ?").bind(email).first();
  if (!f || f.expira < Date.now()) return error("El código venció. Pide uno nuevo.");
  if (f.intentos >= MAX_INTENTOS) {
    await D.prepare("DELETE FROM codigos WHERE email = ?").bind(email).run();
    return error("Demasiados intentos. Pide un código nuevo.");
  }
  if (!igual(await hmac(env, `${email}:${codigo}`), f.hash)) {
    await D.prepare("UPDATE codigos SET intentos = intentos + 1 WHERE email = ?").bind(email).run();
    return error("Código incorrecto.");
  }
  await D.prepare("DELETE FROM codigos WHERE email = ?").bind(email).run();
  const expira = Date.now() + DIAS_SESION * 86_400_000;
  const valor = `${encodeURIComponent(email)}.${expira}.${await hmac(env, `${email}.${expira}`)}`;
  return json({ ok: true, sesion: valor }, 200, {
    "set-cookie": `${COOKIE}=${valor}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DIAS_SESION * 86400}`,
  });
}

// ————————————————————————— datos del panel

async function datos(D, yo) {
  const [prod, mov, eq, aj, gas] = await Promise.all([
    D.prepare("SELECT * FROM productos ORDER BY orden").all(),
    D.prepare("SELECT * FROM movimientos ORDER BY fecha DESC, creado DESC, id").all(),
    D.prepare("SELECT email, nombre, ciudad FROM equipo ORDER BY creado").all(),
    ajustes(D),
    D.prepare("SELECT * FROM gastos ORDER BY fecha DESC, creado DESC").all(),
  ]);
  const rem = await D.prepare("SELECT * FROM remisiones").all();
  const abo = await D.prepare("SELECT a.*, (SELECT length(c.img) FROM comprobantes c WHERE c.abono_id = a.id) AS comp FROM abonos a ORDER BY a.fecha DESC, a.creado DESC").all();
  const ent = await D.prepare("SELECT * FROM entregas ORDER BY fecha DESC, creado DESC").all();
  const ree = await D.prepare("SELECT * FROM reembolsos ORDER BY fecha DESC, creado DESC").all();
  const pts = await D.prepare("SELECT id, nombre, direccion, mapa, creado, ciudad, length(foto) AS tieneFoto FROM puntos ORDER BY creado").all();
  const eqC = await D.prepare("SELECT email, ciudad FROM equipo").all();
  const apc = await D.prepare("SELECT grupo FROM comprobantes_ap").all();
  const enc = await D.prepare("SELECT entrega_id FROM comprobantes_en").all();
  return {
    apComp: apc.results.map((r) => r.grupo),
    entComp: enc.results.map((r) => r.entrega_id),
    ciudades: await ciudades(D),
    miCiudad: await ciudadDe(D, {}, yo),
    ok: true,
    yo,
    esDueno: yo === DUENO,
    dueno: DUENO,
    hoy: hoyChihuahua(),
    productos: prod.results,
    movimientos: mov.results,
    equipo: eq.results,
    ajustes: aj,
    gastos: gas.results,
    remisiones: rem.results,
    abonos: abo.results,
    entregas: ent.results,
    reembolsos: ree.results,
    puntos: pts.results,
    equipoCiudad: Object.fromEntries(eqC.results.map((e) => [e.email, e.ciudad])),
  };
}

async function ciudades(D) {
  const { results } = await D.prepare("SELECT id, nombre, whatsapp, orden, publica FROM ciudades ORDER BY orden, creado").all();
  return results;
}
// Ciudad de una operación: la que manda el panel si existe; si no, la de la persona; si no, Chihuahua.
async function ciudadDe(D, body, yo) {
  const cs = await ciudades(D);
  if (body && cs.some((c) => c.id === body.ciudad)) return body.ciudad;
  const e = yo ? await D.prepare("SELECT ciudad FROM equipo WHERE email = ?").bind(yo).first() : null;
  return e && cs.some((c) => c.id === e.ciudad) ? e.ciudad : (cs[0] ? cs[0].id : "chihuahua");
}

async function stockPorProducto(D, ciudad) {
  const { results } = await D.prepare(
    `SELECT producto_id, SUM(CASE WHEN tipo IN ('entrada','devolucion','ajuste','traspaso') THEN cantidad
       WHEN consigna = 1 OR porllegar = 1 THEN 0 ELSE -cantidad END) AS stock
     FROM movimientos ${ciudad ? "WHERE ciudad = ?" : ""} GROUP BY producto_id`).bind(...(ciudad ? [ciudad] : [])).all();
  return Object.fromEntries(results.map((r) => [r.producto_id, Number(r.stock) || 0]));
}

async function guardarMovimiento(D, yo, body) {
  const tipo = String(body.tipo);
  if (!TIPOS.includes(tipo)) return error("Tipo de movimiento no válido.");
  const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
  const precio = ["venta", "entrada", "consigna", "apartado"].includes(tipo) ? Number(body.precio) || 0 : 0;
  if (tipo === "consigna" && !texto(body.cliente, 80)) return error("Pon a qué tienda o persona se le dejó.");
  if (tipo === "apartado" && !texto(body.cliente, 80)) return error("Pon para quién es el apartado.");
  if (!Number.isFinite(precio) || precio < 0 || precio > 100000) return error("Revisa el precio.");
  if ((tipo === "venta") && precio === 0 && !body.sinCobro) return error("Pon el precio por bolsa.");
  const { results: prods } = await D.prepare("SELECT id FROM productos").all();
  const validos = new Set(prods.map((p) => p.id));
  const items = (Array.isArray(body.items) ? body.items : [])
    .map((i) => ({ id: String(i.producto_id), n: Math.trunc(Number(i.cantidad)) }))
    .filter((i) => validos.has(i.id) && i.n > 0 && i.n <= 10000);
  if (!items.length) return error("Agrega al menos una bolsa.");

  const ciudad = await ciudadDe(D, body, yo);
  const porllegar = tipo === "apartado" && body.porllegar ? 1 : 0;
  if (tipo !== "entrada" && tipo !== "devolucion" && !body.forzar && !porllegar) {
    const stock = await stockPorProducto(D, ciudad);
    const faltan = items.filter((i) => (stock[i.id] ?? 0) < i.n);
    if (faltan.length) return json({ ok: false, sinStock: faltan.map((i) => ({ id: i.id, hay: stock[i.id] ?? 0, pides: i.n })) }, 409);
  }

  const grupo = "g-" + crypto.randomUUID();
  const ahora = Date.now();
  const cliente = texto(body.cliente, 80);
  const nota = texto(body.nota, 300);
  let anticipo = tipo === "apartado" ? Math.round((Number(body.anticipo) || 0) * 100) / 100 : 0;
  if (!Number.isFinite(anticipo) || anticipo < 0 || anticipo > 1000000) return error("Revisa el anticipo.");
  const pagoEnt = tipo === "entrada" ? await pagoDe(D, body.pago, yo) : "";
  const antmetodo = (tipo === "apartado" && anticipo > 0) || tipo === "venta" ? metodoDe({ metodo: body.antmetodo }) : "";
  const st = items.map((i, k) =>
    D.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, ciudad, anticipo, pago, porllegar, antmetodo)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(grupo, tipo, i.id, i.n, precio, cliente, nota, yo, fecha, ahora, ciudad, k === 0 ? anticipo : 0, pagoEnt, porllegar, antmetodo));
  if (((tipo === "apartado" && anticipo > 0) || tipo === "venta") && esImagen(body.antcomp))
    st.push(D.prepare("INSERT OR REPLACE INTO comprobantes_ap (grupo, img, quien, creado) VALUES (?,?,?,?)").bind(grupo, body.antcomp, yo, ahora));
  if (tipo === "consigna") {
    let tel = String(body.telefono ?? "").replace(/\D/g, "");
    if (tel.length === 10) tel = "52" + tel;
    st.push(D.prepare("INSERT OR REPLACE INTO remisiones (grupo, telefono, creado) VALUES (?, ?, ?)").bind(grupo, tel.slice(0, 15), ahora));
  }
  await D.batch(st);
  return json({ ok: true, grupo });
}

// Conteo real de bodega: guarda la diferencia por sabor como "ajuste" (+/-). Se cuentan solo las disponibles (lo apartado va en otra bolsa).
async function ajustarConteo(D, yo, body) {
  const conteo = body.conteo && typeof body.conteo === "object" ? body.conteo : {};
  const ciudad = await ciudadDe(D, body, yo);
  const stock = await stockPorProducto(D, ciudad);
  const grupo = "g-" + crypto.randomUUID(), ahora = Date.now(), fecha = hoyChihuahua();
  const nota = texto(body.nota, 300) || "Ajuste por conteo";
  const st = [];
  for (const id of Object.keys(stock)) {
    if (conteo[id] === undefined || conteo[id] === "") continue;
    const real = Math.trunc(Number(conteo[id]));
    if (!Number.isFinite(real) || real < 0 || real > 100000) return error("Revisa los números del conteo.");
    const dif = real - (stock[id] || 0); // se cuentan solo las disponibles; lo apartado va aparte
    if (dif) st.push(D.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, ciudad)
      VALUES (?, 'ajuste', ?, ?, 0, '', ?, ?, ?, ?, ?)`).bind(grupo, id, dif, nota, yo, fecha, ahora, ciudad));
  }
  if (!st.length) return json({ ok: true, cambios: 0 });
  await D.batch(st);
  return json({ ok: true, cambios: st.length, grupo });
}

// Traspaso entre ciudades: sale de una bodega y entra a la otra en el mismo grupo (no es venta).
async function traspasar(D, yo, body) {
  const cs = await ciudades(D), ids = cs.map((c) => c.id);
  const de = String(body.de || ""), a = String(body.a || "");
  if (!ids.includes(de) || !ids.includes(a) || de === a) return error("Elige de qué ciudad sale y a cuál llega.");
  const { results: prods } = await D.prepare("SELECT id FROM productos").all();
  const validos = new Set(prods.map((p) => p.id));
  const items = (Array.isArray(body.items) ? body.items : []).map((i) => ({ id: String(i.producto_id), n: Math.trunc(Number(i.cantidad)) }))
    .filter((i) => validos.has(i.id) && i.n > 0 && i.n <= 10000);
  if (!items.length) return error("Agrega al menos una bolsa.");
  if (!body.forzar) {
    const stock = await stockPorProducto(D, de);
    const faltan = items.filter((i) => (stock[i.id] ?? 0) < i.n);
    if (faltan.length) return json({ ok: false, sinStock: faltan.map((i) => ({ id: i.id, hay: stock[i.id] ?? 0, pides: i.n })) }, 409);
  }
  const nom = (id) => (cs.find((c) => c.id === id) || {}).nombre || id;
  const grupo = "g-" + crypto.randomUUID(), ahora = Date.now(), fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua(), nota = texto(body.nota, 300);
  const st = [];
  for (const i of items) {
    st.push(D.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, ciudad)
      VALUES (?, 'traspaso', ?, ?, 0, ?, ?, ?, ?, ?, ?)`).bind(grupo, i.id, -i.n, "→ " + nom(a), nota, yo, fecha, ahora, de));
    st.push(D.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, ciudad)
      VALUES (?, 'traspaso', ?, ?, 0, ?, ?, ?, ?, ?, ?)`).bind(grupo, i.id, i.n, "← " + nom(de), nota, yo, fecha, ahora, a));
  }
  await D.batch(st);
  return json({ ok: true, grupo });
}

// Visita a una tienda con consigna: lo vendido cuenta como venta, lo que regresa vuelve a bodega.
async function liquidar(D, yo, body) {
  const tienda = texto(body.tienda, 80);
  if (!tienda) return error("Falta la tienda.");
  const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
  const precio = Number(body.precio);
  if (!Number.isFinite(precio) || precio < 0 || precio > 100000) return error("Revisa el precio.");
  const { results: prods } = await D.prepare("SELECT id FROM productos").all();
  const validos = new Set(prods.map((p) => p.id));
  const lista = (o) => Object.entries(o || {}).map(([id, n]) => ({ id, n: Math.trunc(Number(n)) })).filter((x) => validos.has(x.id) && x.n > 0 && x.n <= 10000);
  const vendidas = lista(body.vendidas), devueltas = lista(body.devueltas), merma = lista(body.merma);
  const pagado = Math.round((Number(body.pagado) || 0) * 100) / 100, cobro = await cobroDe(D, body, yo);
  if (!Number.isFinite(pagado) || pagado < 0 || pagado > 1000000) return error("Revisa cuánto te pagó.");
  if (!vendidas.length && !devueltas.length && !merma.length) return error("Pon cuántas se vendieron o regresan.");
  const ahora = Date.now(), nota = texto(body.nota, 300), ciudad = await ciudadDe(D, body, yo);
  const ins = (grupo, tipo, x, p, consigna) => D.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, consigna, ciudad)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(grupo, tipo, x.id, x.n, p, tienda, nota, yo, fecha, ahora, consigna, ciudad);
  const gV = "g-" + crypto.randomUUID(), gD = "g-" + crypto.randomUUID(), gM = "g-" + crypto.randomUUID();
  await D.batch([
    ...vendidas.map((x) => ins(gV, "venta", x, precio, 1)),
    ...devueltas.map((x) => ins(gD, "devolucion", x, 0, 1)),
    ...merma.map((x) => ins(gM, "merma", x, 0, 1)),
    ...(pagado > 0 ? [D.prepare("INSERT INTO abonos (tienda, monto, fecha, nota, quien, grupo, ciudad, creado) VALUES (?,?,?,?,?,?,?,?)")
      .bind(tienda, pagado, fecha, "Pago al cobrar", yo, vendidas.length ? gV : devueltas.length ? gD : gM, ciudad, ahora)] : []),
    ...(pagado > 0 ? [D.prepare("UPDATE abonos SET cobro = ?, metodo = ? WHERE grupo = ? AND creado = ?").bind(cobro, metodoDe(body), vendidas.length ? gV : devueltas.length ? gD : gM, ahora)] : []),
  ]);
  if (pagado > 0 && esImagen(body.comprobante)) {
    const ab = await D.prepare("SELECT id FROM abonos WHERE grupo = ? AND creado = ?").bind(vendidas.length ? gV : devueltas.length ? gD : gM, ahora).first();
    if (ab) await D.prepare("INSERT OR REPLACE INTO comprobantes (abono_id, img, quien, creado) VALUES (?,?,?,?)").bind(ab.id, body.comprobante, yo, Date.now()).run();
  }
  return json({ ok: true });
}

async function guardarAjustes(D, body) {
  const actual = await ajustes(D);
  const nuevo = { ...actual };
  if (body.costo !== undefined) {
    const c = Number(body.costo);
    if (!Number.isFinite(c) || c < 0) return error("Revisa el costo.");
    nuevo.costo = c;
  }
  if (Array.isArray(body.precios)) {
    const p = body.precios
      .map((x) => ({ nombre: texto(x.nombre, 30), valor: Number(x.valor) }))
      .filter((x) => x.nombre && Number.isFinite(x.valor) && x.valor >= 0)
      .slice(0, 8);
    if (!p.length) return error("Deja al menos un precio.");
    nuevo.precios = p;
  }
  if (body.mostrarAgotados !== undefined) nuevo.mostrarAgotados = !!body.mostrarAgotados;
  // Cambiar el costo de toda la mercancía que ya llegó (la ganancia usa el costo de las entradas).
  if (body.aplicarCosto && Number(body.costo) > 0 && Number(body.costo) < 10000) {
    await D.prepare("UPDATE movimientos SET precio = ? WHERE tipo = 'entrada'").bind(Number(body.costo)).run();
  }
  if (body.whatsapp !== undefined) {
    let w = String(body.whatsapp).replace(/\D/g, "");
    if (w.length === 10) w = "52" + w;
    if (w.length < 12 || w.length > 13) return error("El WhatsApp debe tener 10 dígitos.");
    nuevo.whatsapp = w;
  }
  if (body.minimo !== undefined) {
    const m = Math.trunc(Number(body.minimo));
    if (!Number.isFinite(m) || m < 1 || m > 200) return error("El pedido mínimo debe ser de 1 a 200 bolsas.");
    nuevo.minimo = m;
  }
  if (body.stockBajo !== undefined) {
    const s = Math.trunc(Number(body.stockBajo));
    if (Number.isFinite(s) && s >= 0 && s < 1000) nuevo.stockBajo = s;
  }
  await D.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES ('ajustes', ?)").bind(JSON.stringify(nuevo)).run();
  return json({ ok: true, ajustes: nuevo });
}

function csv(movs, productos) {
  const nom = Object.fromEntries(productos.map((p) => [p.id, `${p.nombre_base} ${p.sabor}`]));
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const filas = [["Fecha", "Tipo", "Sabor", "Bolsas", "Precio por bolsa", "Total", "Cliente", "Quién", "Nota"]];
  for (const m of movs) {
    filas.push([m.fecha, m.tipo === "venta" && m.consigna ? "venta (consigna)" : m.tipo, nom[m.producto_id] || m.producto_id, m.cantidad, m.precio,
      m.tipo === "venta" ? m.precio * m.cantidad : "", m.cliente, m.quien, m.nota]);
  }
  return "﻿" + filas.map((f) => f.map(esc).join(",")).join("\r\n");
}

// ————————————————————————— API

async function api(req, env, url) {
  const D = await db(env);
  const ruta = url.pathname.replace(/^\/api/, "");
  const metodo = req.method;
  let body = {};
  if (metodo === "POST" || metodo === "PUT" || metodo === "DELETE") {
    const tipo = req.headers.get("content-type") || "";
    if (metodo !== "DELETE" && !tipo.includes("application/json")) return error("Formato no válido.", 415);
    if (tipo.includes("application/json")) body = await req.json().catch(() => ({}));
  }

  // Público: lo usa la página para el WhatsApp y los sabores agotados.
  if (ruta === "/publico" && metodo === "GET") {
    const [aj, stock, pts] = await Promise.all([ajustes(D), stockPorProducto(D),
      D.prepare(`SELECT nombre, direccion, mapa, ciudad, CASE WHEN foto LIKE '/%' THEN foto WHEN foto <> '' THEN '/api/punto-foto/' || id || '?v=' || length(foto) ELSE '' END AS foto
        FROM puntos ORDER BY creado`).all()]);
    const precio = Math.max(0, ...aj.precios.map((p) => Number(p.valor) || 0));
    return json({ whatsapp: aj.whatsapp, precio, minimo: aj.minimo || 10, agotados: aj.mostrarAgotados ? Object.keys(stock).filter((k) => stock[k] <= 0) : [], puntos: pts.results, ciudades: (await ciudades(D)).filter((c) => c.publica || c.id === url.searchParams.get("ciudad")).map(({ id, nombre, whatsapp }) => ({ id, nombre, whatsapp })) }, 200, {
      "cache-control": "public, max-age=60",
    });
  }
  // Remisión de consigna: liga pública (el folio es un id largo imposible de adivinar).
  const mRem = /^\/remision\/(g-[\w-]+)(\/confirmar)?$/.exec(ruta);
  if (mRem) {
    const grupo = mRem[1];
    const { results: movs } = await D.prepare(
      `SELECT m.*, p.nombre_base, p.sabor FROM movimientos m JOIN productos p ON p.id = m.producto_id
       WHERE m.grupo = ? AND m.tipo = 'consigna' ORDER BY p.orden`).bind(grupo).all();
    if (!movs.length) return error("No encontramos esta remisión.", 404);
    let rem = await D.prepare("SELECT * FROM remisiones WHERE grupo = ?").bind(grupo).first();
    if (mRem[2] && metodo === "POST") {
      if (!rem) {
        await D.prepare("INSERT OR IGNORE INTO remisiones (grupo, creado) VALUES (?, ?)").bind(grupo, Date.now()).run();
      }
      const nombre = texto(body.nombre, 60);
      if (!nombre) return error("Escribe tu nombre para confirmar.");
      const firma = typeof body.firma === "string" && body.firma.startsWith("data:image/png;base64,") && body.firma.length < 120000 ? body.firma : "";
      await D.prepare("UPDATE remisiones SET confirmado = ?, confirmado_por = ?, firma = ? WHERE grupo = ? AND confirmado = 0")
        .bind(Date.now(), nombre, firma, grupo).run();
      rem = await D.prepare("SELECT * FROM remisiones WHERE grupo = ?").bind(grupo).first();
    } else if (metodo !== "GET") return error("No permitido.", 405);
    const aj = await ajustes(D);
    const m0 = movs[0];
    return json({
      ok: true,
      folio: grupo.replace(/-/g, "").slice(-6).toUpperCase(),
      tienda: m0.cliente, fecha: m0.fecha, precio: m0.precio, nota: m0.nota,
      items: movs.map((m) => ({ nombre: `${m.nombre_base} ${m.sabor}`, cantidad: m.cantidad })),
      confirmado: rem?.confirmado || 0, confirmado_por: rem?.confirmado_por || "", firma: rem?.firma || "",
      whatsapp: aj.whatsapp,
    }, 200, { "x-robots-tag": "noindex" });
  }
  const mFoto = /^\/punto-foto\/(\d+)$/.exec(ruta);
  if (mFoto && metodo === "GET") {
    const r = await D.prepare("SELECT foto FROM puntos WHERE id = ?").bind(Number(mFoto[1])).first();
    const m = /^data:(image\/(?:jpeg|webp|png));base64,(.+)$/.exec(r?.foto || "");
    if (!m) return error("Sin foto.", 404);
    const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { "content-type": m[1], "cache-control": "public, max-age=86400" } });
  }
  if (ruta === "/login/codigo" && metodo === "POST") return pedirCodigo(env, D, body);
  if (ruta === "/login/verificar" && metodo === "POST") return verificar(env, D, body);
  if (ruta === "/logout" && metodo === "POST") {
    return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  }

  const yo = await sesion(req, env, D);
  if (!yo) return error("Tu sesión terminó. Vuelve a entrar.", 401);
  const esDueno = yo === DUENO;

  if (ruta === "/datos" && metodo === "GET") return json(await datos(D, yo));
  if (ruta === "/movimientos" && metodo === "POST") return guardarMovimiento(D, yo, body);
  if (ruta === "/consigna/liquidar" && metodo === "POST") return liquidar(D, yo, body);
  if (ruta === "/abonos" && metodo === "POST") {
    const tienda = texto(body.tienda, 80), monto = Math.round((Number(body.monto) || 0) * 100) / 100;
    if (!tienda) return error("Falta la tienda.");
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1000000) return error("Pon el monto del abono.");
    const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
    const nuevo = await D.prepare("INSERT INTO abonos (tienda, monto, fecha, nota, quien, grupo, ciudad, creado, cobro, metodo) VALUES (?,?,?,?,?,'',?,?,?,?) RETURNING id")
      .bind(tienda, monto, fecha, texto(body.nota, 200), yo, await ciudadDe(D, body, yo), Date.now(), await cobroDe(D, body, yo), metodoDe(body)).first();
    if (nuevo && esImagen(body.comprobante)) await D.prepare("INSERT OR REPLACE INTO comprobantes (abono_id, img, quien, creado) VALUES (?,?,?,?)").bind(nuevo.id, body.comprobante, yo, Date.now()).run();
    return json({ ok: true });
  }
  const mAbo = /^\/abonos\/(\d+)$/.exec(ruta);
  if (mAbo && metodo === "DELETE") {
    await D.batch([D.prepare("DELETE FROM abonos WHERE id = ?").bind(Number(mAbo[1])), D.prepare("DELETE FROM comprobantes WHERE abono_id = ?").bind(Number(mAbo[1]))]);
    return json({ ok: true });
  }
  // Comprobante de un pago: verlo, subirlo o cambiarlo. Forma de pago: cambiarla después.
  const mComp = /^\/abonos\/(\d+)\/comprobante$/.exec(ruta);
  if (mComp && metodo === "GET") {
    const c = await D.prepare("SELECT img FROM comprobantes WHERE abono_id = ?").bind(Number(mComp[1])).first();
    return c ? json({ ok: true, img: c.img }) : error("Ese pago no tiene comprobante.", 404);
  }
  if (mComp && metodo === "POST") {
    if (!esImagen(body.img)) return error("La imagen no se pudo leer o pesa demasiado.");
    const ab = await D.prepare("SELECT id FROM abonos WHERE id = ?").bind(Number(mComp[1])).first();
    if (!ab) return error("Ese pago ya no existe.", 404);
    await D.prepare("INSERT OR REPLACE INTO comprobantes (abono_id, img, quien, creado) VALUES (?,?,?,?)").bind(ab.id, body.img, yo, Date.now()).run();
    return json({ ok: true });
  }
  const mMet = /^\/abonos\/(\d+)\/metodo$/.exec(ruta);
  if (mMet && metodo === "POST") {
    await D.prepare("UPDATE abonos SET metodo = ? WHERE id = ?").bind(metodoDe(body), Number(mMet[1])).run();
    return json({ ok: true });
  }
  if (ruta === "/entregas" && metodo === "POST") {
    const monto = Math.round((Number(body.monto) || 0) * 100) / 100;
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1000000) return error("Pon cuánto dinero entregó.");
    const de = body.de === CUENTA ? CUENTA : await cobroDe(D, { cobro: body.de }, yo), a = body.a === CUENTA ? CUENTA : await cobroDe(D, { cobro: body.a }, yo);
    if (de === a) return error("Quien entrega y quien recibe tienen que ser distintos.");
    const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
    const r = await D.prepare("INSERT INTO entregas (de, a, monto, fecha, nota, quien, ciudad, creado) VALUES (?,?,?,?,?,?,?,?) RETURNING id")
      .bind(de, a, monto, fecha, texto(body.nota, 200), yo, await ciudadDe(D, body, yo), Date.now()).first();
    if (r && esImagen(body.img)) await D.prepare("INSERT OR REPLACE INTO comprobantes_en (entrega_id, img, quien, creado) VALUES (?,?,?,?)").bind(r.id, body.img, yo, Date.now()).run();
    return json({ ok: true });
  }
  if (ruta === "/reembolsos" && metodo === "POST") {
    const monto = Math.round((Number(body.monto) || 0) * 100) / 100;
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1000000) return error("Pon cuánto se le regresó.");
    const a = await cobroDe(D, { cobro: body.a }, yo), de = await cobroDe(D, { cobro: body.de }, yo);
    const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
    await D.prepare("INSERT INTO reembolsos (a, de, monto, fecha, nota, quien, ciudad, creado) VALUES (?,?,?,?,?,?,?,?)")
      .bind(a, de, monto, fecha, texto(body.nota, 200), yo, await ciudadDe(D, body, yo), Date.now()).run();
    return json({ ok: true });
  }
  const mRee = /^\/reembolsos\/(\d+)$/.exec(ruta);
  if (mRee && metodo === "DELETE") {
    await D.prepare("DELETE FROM reembolsos WHERE id = ?").bind(Number(mRee[1])).run();
    return json({ ok: true });
  }
  const mPagoE = /^\/movimientos\/([^/]+)\/pago$/.exec(ruta);
  if (mPagoE && metodo === "POST") {
    const pago = await pagoDe(D, body.pago, yo);
    await D.prepare("UPDATE movimientos SET pago = ? WHERE grupo = ? AND tipo = 'entrada'").bind(pago, decodeURIComponent(mPagoE[1])).run();
    return json({ ok: true });
  }
  const mEntD = /^\/entregas\/(\d+)$/.exec(ruta);
  if (mEntD && metodo === "DELETE") {
    await D.batch([D.prepare("DELETE FROM entregas WHERE id = ?").bind(Number(mEntD[1])), D.prepare("DELETE FROM comprobantes_en WHERE entrega_id = ?").bind(Number(mEntD[1]))]);
    return json({ ok: true });
  }
  const mEntC = /^\/entregas\/(\d+)\/comprobante$/.exec(ruta);
  if (mEntC && metodo === "GET") {
    const c = await D.prepare("SELECT img FROM comprobantes_en WHERE entrega_id = ?").bind(Number(mEntC[1])).first();
    return c ? json({ ok: true, img: c.img }) : error("Esa entrega no tiene comprobante.", 404);
  }
  if (mEntC && metodo === "POST") {
    if (!esImagen(body.img)) return error("La imagen no se pudo leer o pesa demasiado.");
    await D.prepare("INSERT OR REPLACE INTO comprobantes_en (entrega_id, img, quien, creado) VALUES (?,?,?,?)").bind(Number(mEntC[1]), body.img, yo, Date.now()).run();
    return json({ ok: true });
  }
  if (ruta === "/ajuste" && metodo === "POST") return ajustarConteo(D, yo, body);
  if (ruta === "/traspaso" && metodo === "POST") return traspasar(D, yo, body);
  if (ruta === "/ciudades" && metodo === "POST") {
    if (!esDueno) return error("Solo Sebas puede agregar ciudades.", 403);
    const nombre = texto(body.nombre, 40);
    if (!nombre) return error("Pon el nombre de la ciudad.");
    const id = nombre.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "ciudad";
    let tel = String(body.whatsapp ?? "").replace(/\D/g, ""); if (tel.length === 10) tel = "52" + tel;
    const n = await D.prepare("SELECT COUNT(*) AS n FROM ciudades").first();
    await D.prepare("INSERT INTO ciudades (id, nombre, whatsapp, orden, creado) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, whatsapp = excluded.whatsapp")
      .bind(id, nombre, tel.slice(0, 15), Number(n.n) || 0, Date.now()).run();
    return json({ ok: true, id });
  }
  const mCiuP = /^\/ciudades\/([\w-]+)\/publica$/.exec(ruta);
  if (mCiuP && metodo === "POST") {
    if (!esDueno) return error("Solo Sebas puede cambiar esto.", 403);
    await D.prepare("UPDATE ciudades SET publica = ? WHERE id = ?").bind(body.publica ? 1 : 0, mCiuP[1]).run();
    return json({ ok: true });
  }
  if (ruta === "/equipo/ciudad" && metodo === "POST") {
    if (!esDueno) return error("Solo Sebas puede cambiar esto.", 403);
    const cs = await ciudades(D);
    if (!cs.some((c) => c.id === body.ciudad)) return error("Ciudad no válida.");
    await D.prepare("UPDATE equipo SET ciudad = ? WHERE email = ?").bind(body.ciudad, limpiarCorreo(body.email)).run();
    return json({ ok: true });
  }
  const mBorrar = /^\/movimientos\/(g-[\w-]+)$/.exec(ruta);
  if (mBorrar && metodo === "DELETE") {
    await D.batch([
      D.prepare("DELETE FROM movimientos WHERE grupo = ?").bind(mBorrar[1]),
      D.prepare("DELETE FROM abonos WHERE grupo = ?").bind(mBorrar[1]),
      D.prepare("DELETE FROM comprobantes_ap WHERE grupo = ?").bind(mBorrar[1]),
    ]);
    return json({ ok: true });
  }
  // Apartado → se entrega como venta o como consigna (mismo grupo, cambia el tipo).
  const mEnt = /^\/movimientos\/(g-[\w-]+)\/entregar$/.exec(ruta);
  if (mEnt && metodo === "POST") {
    const como = body.como === "consigna" ? "consigna" : "venta";
    const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
    const st = [D.prepare("UPDATE movimientos SET tipo = ?, fecha = ?, porllegar = 0 WHERE grupo = ? AND tipo = 'apartado'").bind(como, fecha, mEnt[1])];
    let antComp = null;
    if (body.precio !== undefined) {
      const precio = Number(body.precio);
      if (!Number.isFinite(precio) || precio < 0 || precio > 100000) return error("Revisa el precio.");
      st.push(D.prepare("UPDATE movimientos SET precio = ? WHERE grupo = ?").bind(precio, mEnt[1]));
    }
    if (como === "consigna") st.push(D.prepare("INSERT OR IGNORE INTO remisiones (grupo, telefono, creado) VALUES (?, '', ?)").bind(mEnt[1], Date.now()));
    if (como === "consigna") {
      // El anticipo del apartado pasa a ser un pago (abono) de esa tienda/persona, para que no se pierda de la caja ni de su cuenta.
      const ap = await D.prepare("SELECT cliente, quien, ciudad, COALESCE(SUM(anticipo), 0) ant, MAX(antmetodo) am FROM movimientos WHERE grupo = ? AND tipo = 'apartado'").bind(mEnt[1]).first();
      if (ap && ap.ant > 0) {
        st.push(D.prepare("INSERT INTO abonos (tienda, monto, fecha, nota, quien, grupo, ciudad, creado, cobro, metodo) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .bind(String(ap.cliente || "").trim(), ap.ant, fecha, "Anticipo del apartado", yo, mEnt[1], ap.ciudad || "chihuahua", Date.now(), ap.quien || yo, ap.am || ""));
        st.push(D.prepare("UPDATE movimientos SET anticipo = 0 WHERE grupo = ?").bind(mEnt[1]));
        antComp = await D.prepare("SELECT img, quien, creado FROM comprobantes_ap WHERE grupo = ?").bind(mEnt[1]).first();
      }
    }
    await D.batch(st);
    if (antComp) {
      // El comprobante del anticipo se pasa al abono que se acaba de crear.
      const ab = await D.prepare("SELECT id FROM abonos WHERE grupo = ? AND nota = 'Anticipo del apartado' ORDER BY id DESC LIMIT 1").bind(mEnt[1]).first();
      if (ab) await D.batch([
        D.prepare("INSERT OR REPLACE INTO comprobantes (abono_id, img, quien, creado) VALUES (?,?,?,?)").bind(ab.id, antComp.img, antComp.quien, antComp.creado),
        D.prepare("DELETE FROM comprobantes_ap WHERE grupo = ?").bind(mEnt[1]),
      ]);
    }
    return json({ ok: true, grupo: mEnt[1] });
  }
  // Apartado sobre pedido: ya llegó la mercancía → ahora sí se separa de la bodega.
  const mLlego = /^\/movimientos\/(g-[\w-]+)\/llego$/.exec(ruta);
  if (mLlego && metodo === "POST") {
    await D.prepare("UPDATE movimientos SET porllegar = 0 WHERE grupo = ? AND tipo = 'apartado'").bind(mLlego[1]).run();
    return json({ ok: true });
  }
  // ¿Cómo pagó? de una venta directa (efectivo | transferencia a la cuenta de Crunchitos).
  const mVMet = /^\/movimientos\/(g-[\w-]+)\/metodo$/.exec(ruta);
  if (mVMet && metodo === "POST") {
    await D.prepare("UPDATE movimientos SET antmetodo = ? WHERE grupo = ? AND tipo = 'venta' AND consigna = 0").bind(metodoDe(body), mVMet[1]).run();
    return json({ ok: true });
  }
  // Comprobante del anticipo de un apartado.
  const mApComp = /^\/movimientos\/(g-[\w-]+)\/comprobante$/.exec(ruta);
  if (mApComp && metodo === "GET") {
    const c = await D.prepare("SELECT img FROM comprobantes_ap WHERE grupo = ?").bind(mApComp[1]).first();
    return c ? json({ ok: true, img: c.img }) : error("Ese anticipo no tiene comprobante.", 404);
  }
  if (mApComp && metodo === "POST") {
    if (!esImagen(body.img)) return error("La imagen no se pudo leer o pesa demasiado.");
    await D.prepare("INSERT OR REPLACE INTO comprobantes_ap (grupo, img, quien, creado) VALUES (?,?,?,?)").bind(mApComp[1], body.img, yo, Date.now()).run();
    return json({ ok: true });
  }
  // Cambiar el anticipo de un apartado (total que ya dio).
  const mAnt = /^\/movimientos\/(g-[\w-]+)\/anticipo$/.exec(ruta);
  if (mAnt && metodo === "POST") {
    const monto = Math.round((Number(body.monto) || 0) * 100) / 100;
    if (!Number.isFinite(monto) || monto < 0 || monto > 1000000) return error("Revisa el anticipo.");
    await D.batch([
      D.prepare("UPDATE movimientos SET anticipo = 0 WHERE grupo = ?").bind(mAnt[1]),
      D.prepare("UPDATE movimientos SET anticipo = ? WHERE id = (SELECT MIN(id) FROM movimientos WHERE grupo = ? AND tipo = 'apartado')").bind(monto, mAnt[1]),
      ...(body.metodo !== undefined ? [D.prepare("UPDATE movimientos SET antmetodo = ? WHERE grupo = ?").bind(monto > 0 ? metodoDe(body) : "", mAnt[1])] : []),
      ...(esImagen(body.img) ? [D.prepare("INSERT OR REPLACE INTO comprobantes_ap (grupo, img, quien, creado) VALUES (?,?,?,?)").bind(mAnt[1], body.img, yo, Date.now())] : []),
    ]);
    return json({ ok: true });
  }
  const mPrecio = /^\/movimientos\/(g-[\w-]+)$/.exec(ruta);
  if (mPrecio && metodo === "PUT" && body.nota !== undefined) {
    // 7 dic 2026: poner o cambiar la nota de cualquier movimiento desde Historial.
    const nota = String(body.nota || "").trim().slice(0, 300);
    await D.prepare("UPDATE movimientos SET nota = ? WHERE grupo = ?").bind(nota, mPrecio[1]).run();
    return json({ ok: true });
  }
  if (mPrecio && metodo === "PUT") {
    const precio = Number(body.precio);
    if (!Number.isFinite(precio) || precio < 0 || precio > 100000) return error("Revisa el precio.");
    await D.prepare("UPDATE movimientos SET precio = ? WHERE grupo = ? AND tipo IN ('venta','entrada','consigna','apartado')").bind(precio, mPrecio[1]).run();
    return json({ ok: true });
  }
  if (ruta === "/gastos" && metodo === "POST") {
    const monto = Number(body.monto);
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1000000) return error("Pon el monto del gasto.");
    const categoria = CATEGORIAS.includes(body.categoria) ? body.categoria : "otro";
    const fecha = esFecha(body.fecha) ? body.fecha : hoyChihuahua();
    const pago = await pagoDe(D, body.pago, yo);
    await D.prepare(`INSERT INTO gastos (fecha, categoria, concepto, monto, pago, nota, quien, creado, ciudad) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(fecha, categoria, texto(body.concepto, 80), Math.round(monto * 100) / 100, pago, texto(body.nota, 300), yo, Date.now(), await ciudadDe(D, body, yo)).run();
    return json({ ok: true });
  }
  const mGasto = /^\/gastos\/(\d+)$/.exec(ruta);
  if (mGasto && metodo === "DELETE") {
    await D.prepare("DELETE FROM gastos WHERE id = ?").bind(Number(mGasto[1])).run();
    return json({ ok: true });
  }
  if (ruta === "/gastos.csv" && metodo === "GET") {
    const { results } = await D.prepare("SELECT * FROM gastos ORDER BY fecha DESC, creado DESC").all();
    const esc = (v) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const filas = [["Fecha", "Categoría", "Concepto", "Monto", "Pagó", "Nota", "Registró"],
      ...results.map((g) => [g.fecha, g.categoria, g.concepto, g.monto, g.pago, g.nota, g.quien])];
    return new Response("\uFEFF" + filas.map((f) => f.map(esc).join(",")).join("\r\n"), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="crunchitos-gastos-${hoyChihuahua()}.csv"`, "cache-control": "no-store" },
    });
  }
  if (ruta === "/ajustes" && metodo === "PUT") return guardarAjustes(D, body);
  if (ruta === "/movimientos.csv" && metodo === "GET") {
    const d = await datos(D, yo);
    return new Response(csv(d.movimientos, d.productos), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="crunchitos-movimientos-${d.hoy}.csv"`,
        "cache-control": "no-store",
      },
    });
  }
  if (ruta === "/equipo" && metodo === "POST") {
    if (!esDueno) return error("Solo Sebas puede agregar personas.", 403);
    const email = limpiarCorreo(body.email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return error("Revisa el correo.");
    const cs = await ciudades(D);
    await D.prepare("INSERT OR REPLACE INTO equipo (email, nombre, creado, ciudad) VALUES (?, ?, ?, ?)")
      .bind(email, texto(body.nombre, 40), Date.now(), cs.some((c) => c.id === body.ciudad) ? body.ciudad : (cs[0] || {}).id || "chihuahua").run();
    return json({ ok: true });
  }
  // Puntos de venta que salen en la página ("Dónde encontrar Crunchitos").
  if (ruta === "/puntos" && metodo === "POST") {
    const nombre = texto(body.nombre, 80);
    if (!nombre) return error("Pon el nombre del lugar.");
    const mapa = String(body.mapa ?? "").trim().slice(0, 300);
    if (mapa && !/^https:\/\//.test(mapa)) return error("La liga del mapa debe empezar con https://");
    await D.prepare("INSERT INTO puntos (nombre, direccion, mapa, foto, creado, ciudad) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(nombre, texto(body.direccion, 120), mapa, fotoValida(body.foto), Date.now(), await ciudadDe(D, body, yo)).run();
    return json({ ok: true });
  }
  const mPtF = /^\/puntos\/(\d+)\/foto$/.exec(ruta);
  if (mPtF && metodo === "PUT") {
    const foto = fotoValida(body.foto);
    if (!foto) return error("No se pudo leer la foto.");
    await D.prepare("UPDATE puntos SET foto = ? WHERE id = ?").bind(foto, Number(mPtF[1])).run();
    return json({ ok: true });
  }
  const mPt = /^\/puntos\/(\d+)$/.exec(ruta);
  if (mPt && metodo === "DELETE") {
    await D.prepare("DELETE FROM puntos WHERE id = ?").bind(Number(mPt[1])).run();
    return json({ ok: true });
  }
  const mEq = /^\/equipo\/(.+)$/.exec(ruta);
  if (mEq && metodo === "DELETE") {
    if (!esDueno) return error("Solo Sebas puede quitar personas.", 403);
    await D.prepare("DELETE FROM equipo WHERE email = ?").bind(limpiarCorreo(decodeURIComponent(mEq[1]))).run();
    return json({ ok: true });
  }
  return error("No encontrado.", 404);
}

// Foto de un punto de venta: la reduce el panel en el cel; aquí solo se valida tipo y tamaño.
function fotoValida(f) {
  return typeof f === "string" && /^data:image\/(jpeg|webp|png);base64,/.test(f) && f.length < 600000 ? f : "";
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname === `www.${DOMINIO}`) {
      url.hostname = DOMINIO;
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(req, env, url);
      } catch (e) {
        console.error(e);
        return error(e?.message?.startsWith("Falta") ? e.message : "Algo falló. Intenta de nuevo.", 500);
      }
    }
    if (url.pathname === "/admin") return Response.redirect(new URL("/admin/", url).toString(), 301);
    // Ligas cortas (27 nov 2026): /pedido para tienditas y vendedores, /paquete para emprendedores. Las viejas del kit redirigen.
    if (url.pathname === "/pedido" || url.pathname === "/paquete") return Response.redirect(new URL(url.pathname + "/" + url.search, url).toString(), 301);
    const viejaKit = /^\/kit\/(pedidos|paquete)(\/.*)?$/.exec(url.pathname);
    if (viejaKit) return Response.redirect(new URL((viejaKit[1] === "pedidos" ? "/pedido/" : "/paquete/") + (viejaKit[2] || "").replace(/^\//, "") + url.search, url).toString(), 301);
    if (/^\/r\/g-[\w-]+\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL("/r/", url), req));
      const r = new Response(page.body, page);
      r.headers.set("x-robots-tag", "noindex, nofollow");
      r.headers.set("cache-control", "no-store");
      return r;
    }
    // Archivos del equipo (PDF para emprendedores, tablas, carteles): solo con sesión del panel.
    if (url.pathname.startsWith("/admin/docs/")) {
      const D = await db(env);
      if (!(await sesion(req, env, D))) return new Response("Entra al panel para ver este archivo.", { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    const res = await env.ASSETS.fetch(req);
    if (url.pathname.startsWith("/admin")) {
      const r = new Response(res.body, res);
      r.headers.set("x-robots-tag", "noindex, nofollow");
      r.headers.set("cache-control", "no-store");
      return r;
    }
    return res;
  },
};


// Arreglo de una sola vez (28 nov 2026, pedido por Sebas): en la Tortillería Jesus se dejaron 35 bolsas nuevas
// ANTES de "Pasar a cobrar", y el conteo tomó esas 35 como vendidas (61 en vez de 26). Se rehace la venta del 28
// con lo real: lo de la consigna vieja − muestras − lo que quedaba (1 rancherito y 3 jícama limón y sal).
// Solo corre si los datos están exactamente como se vieron; si no, deja la razón en meta y no toca nada.
async function arreglarTortilleria28(DB) {
  const LLAVE = "fix_tortilleria_28nov_v1";
  if (await DB.prepare("SELECT valor FROM meta WHERE llave = ?").bind(LLAVE).first()) return;
  const marcar = (v) => DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES (?, ?)").bind(LLAVE, v).run();
  try {
    const T = "Tortilleria Jesus", DIA = "2026-11-28", QUEDAN = { "jicama-rancherito": 1, "jicama-limon": 3 };
    const ventas = (await DB.prepare("SELECT * FROM movimientos WHERE tipo = 'venta' AND consigna = 1 AND TRIM(cliente) = ? AND fecha = ?").bind(T, DIA).all()).results;
    const grupos = [...new Set(ventas.map((v) => v.grupo))];
    const totalV = ventas.reduce((n, v) => n + v.cantidad, 0);
    if (grupos.length !== 1 || totalV !== 61) return marcar("omitido: ventas del 28 = " + totalV + " en " + grupos.length + " grupos");
    const viejas = (await DB.prepare("SELECT producto_id, SUM(cantidad) n, MAX(precio) p FROM movimientos WHERE tipo = 'consigna' AND TRIM(cliente) = ? AND fecha < ? GROUP BY producto_id").bind(T, DIA).all()).results;
    const totalViejas = viejas.reduce((n, v) => n + v.n, 0);
    if (totalViejas !== 33) return marcar("omitido: consigna vieja = " + totalViejas);
    const salen = {};
    for (const r of (await DB.prepare("SELECT producto_id, SUM(cantidad) n FROM movimientos WHERE consigna = 1 AND tipo IN ('merma', 'devolucion') AND TRIM(cliente) = ? GROUP BY producto_id").bind(T).all()).results) salen[r.producto_id] = r.n;
    const nuevas = [];
    for (const v of viejas) {
      const n = v.n - (salen[v.producto_id] || 0) - (QUEDAN[v.producto_id] || 0);
      if (n < 0) return marcar("omitido: negativo en " + v.producto_id);
      if (n > 0) nuevas.push({ id: v.producto_id, n, p: v.p });
    }
    const base = ventas[0];
    await DB.batch([
      DB.prepare("DELETE FROM movimientos WHERE grupo = ?").bind(base.grupo),
      DB.prepare("DELETE FROM abonos WHERE grupo = ?").bind(base.grupo),
      ...nuevas.map((x) => DB.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, ciudad, consigna)
        VALUES (?, 'venta', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).bind(base.grupo, x.id, x.n, x.p, base.cliente, base.nota || "", base.quien, DIA, base.creado, base.ciudad || "chihuahua")),
      DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES (?, ?)").bind(LLAVE, "hecho: " + nuevas.reduce((n, x) => n + x.n, 0) + " vendidas"),
    ]);
  } catch (e) { await marcar("error: " + String(e && e.message || e).slice(0, 150)); }
}

// 3 dic 2026: Sebas registró la consigna nueva (40) en la tortillería ANTES de contar. Contó que de la consigna
// anterior (39) quedaban 11 (5 plátano natural, 3 jícama limón, 3 habanero): se vendieron 28. Solo corre si lo que
// hay en la tienda coincide exacto con lo esperado; si no, deja la razón en meta y no toca nada.
async function arreglarTortilleria3dic(DB) {
  const LLAVE = "fix_tortilleria_3dic_v1";
  if (await DB.prepare("SELECT valor FROM meta WHERE llave = ?").bind(LLAVE).first()) return;
  const marcar = (v) => DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES (?, ?)").bind(LLAVE, v).run();
  try {
    const T = "Tortilleria Jesus", DIA = "2026-12-03";
    const ESPERADO = { "platano-canela": 33, "jicama-habanero": 20, "platano-natural": 11, "jicama-limon": 5, "platano-sal": 4, "pepino-adobado": 4, "pepino-limon": 1, "jicama-rancherito": 1 };
    const VENDIDAS = { "platano-canela": 13, "jicama-habanero": 7, "platano-natural": 2, "pepino-adobado": 4, "pepino-limon": 1, "jicama-rancherito": 1 };
    const movs = (await DB.prepare("SELECT * FROM movimientos WHERE TRIM(cliente) = ? ORDER BY fecha, creado").bind(T).all()).results;
    const hoyCons = movs.filter((m) => m.tipo === "consigna" && m.fecha === DIA).reduce((n, m) => n + m.cantidad, 0);
    if (hoyCons !== 40) return marcar("omitido: consigna de hoy = " + hoyCons);
    if (movs.some((m) => m.consigna === 1 && m.fecha === DIA)) return marcar("omitido: ya hay cobro registrado hoy");
    const tiene = {};
    for (const m of movs) {
      if (m.tipo === "consigna") tiene[m.producto_id] = (tiene[m.producto_id] || 0) + m.cantidad;
      else if (m.consigna === 1 && ["venta", "merma", "devolucion"].includes(m.tipo)) tiene[m.producto_id] = (tiene[m.producto_id] || 0) - m.cantidad;
    }
    const ids = new Set([...Object.keys(tiene).filter((k) => tiene[k]), ...Object.keys(ESPERADO)]);
    for (const k of ids) if ((tiene[k] || 0) !== (ESPERADO[k] || 0)) return marcar("omitido: " + k + " tiene " + (tiene[k] || 0) + ", esperaba " + (ESPERADO[k] || 0));
    // Precio de cada bolsa vendida: el de la consigna más vieja que todavía tenía de ese sabor (primero en entrar, primero en salir).
    const filas = [];
    for (const [id, n] of Object.entries(VENDIDAS)) {
      let salio = movs.filter((m) => m.producto_id === id && m.consigna === 1 && ["venta", "merma", "devolucion"].includes(m.tipo)).reduce((a, m) => a + m.cantidad, 0);
      let falta = n;
      for (const c of movs.filter((m) => m.producto_id === id && m.tipo === "consigna" && m.fecha < DIA)) {
        const libre = Math.max(0, c.cantidad - salio); salio = Math.max(0, salio - c.cantidad);
        const t = Math.min(libre, falta); if (t > 0) { filas.push({ id, n: t, p: c.precio }); falta -= t; }
        if (!falta) break;
      }
      if (falta) return marcar("omitido: no alcanza la consigna vieja de " + id);
    }
    const g = "g-" + crypto.randomUUID(), ahora = Date.now(), base = movs.find((m) => m.tipo === "consigna" && m.fecha === DIA);
    await DB.batch([
      ...filas.map((x) => DB.prepare(`INSERT INTO movimientos (grupo, tipo, producto_id, cantidad, precio, cliente, nota, quien, fecha, creado, ciudad, consigna)
        VALUES (?, 'venta', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).bind(g, x.id, x.n, x.p, base.cliente, "Cobro del 3 dic: quedaban 11 de la consigna anterior", base.quien, DIA, ahora - 60000, base.ciudad || "chihuahua")),
      DB.prepare("INSERT OR REPLACE INTO meta (llave, valor) VALUES (?, ?)").bind(LLAVE, "hecho: " + filas.reduce((n, x) => n + x.n, 0) + " vendidas, $" + filas.reduce((n, x) => n + x.n * x.p, 0)),
    ]);
  } catch (e) { await marcar("error: " + String(e && e.message || e).slice(0, 150)); }
}

// Quién cobró: el dueño o alguien del equipo; si no viene o no existe, el que registra.
// De dónde salió el dinero: "caja:<correo>" (caja que traía esa persona) o "<correo>" (inversión de su bolsa).
async function pagoDe(D, v, yo) {
  const t = String(v || "").trim().toLowerCase();
  if (!t || t === "caja") return "caja:" + yo;
  if (t === "caja:" + CUENTA) return "caja:" + CUENTA; // pagado desde la cuenta BBVA de Crunchitos
  if (t.startsWith("caja:")) return "caja:" + (await cobroDe(D, { cobro: t.slice(5) }, yo));
  return cobroDe(D, { cobro: t }, yo);
}
// "Cuenta Crunchitos" (BBVA a nombre de Víctor): donde queda lo que entra por transferencia. Se usa como un "quién" más en entregas.
const CUENTA = "cuenta";
function metodoDe(body) { const m = String((body && body.metodo) || ""); return m === "efectivo" || m === "transferencia" ? m : ""; }
// Foto del comprobante: data URL de imagen, ya achicada en el cel (máx. ~1.5 MB de texto).
function esImagen(v) { return typeof v === "string" && v.length < 1500000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v); }
async function cobroDe(D, body, yo) {
  const c = String((body && body.cobro) || "").trim().toLowerCase();
  if (!c || c === yo) return yo;
  if (c === DUENO) return c;
  const e = await D.prepare("SELECT email FROM equipo WHERE email = ?").bind(c).first();
  return e ? c : yo;
}
