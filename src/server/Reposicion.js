/**
 * Reposición automática. La persona carga solo el stock mínimo; lo demás se calcula por producto con sus ventas:
 *  1. Ventas confirmadas (también las importadas) agrupadas por semana, hasta 26 semanas y sin contar el día en curso.
 *     Las semanas sin ventas valen cero. Se cuentan desde el primer movimiento del producto, y desde que la empresa registra ventas.
 *  2. Regresión lineal por mínimos cuadrados. La recta da la venta esperada; los residuos, cuánto suele apartarse la realidad.
 *  3. Punto de reposición = venta esperada durante la demora del proveedor + colchón.
 *     Stock objetivo = venta esperada durante la demora y los días que tiene que alcanzar el pedido (3 demoras, con un mínimo) + colchón.
 *     Colchón = lo mayor entre el stock mínimo y el margen estadístico (error de predicción al nivel de confianza elegido).
 *  4. Hasta 60 días corridos después del primer movimiento manda el stock mínimo: se repone al llegar a él y hasta el doble.
 *     Si falta, vale el mínimo general.
 *  5. Demora, cobertura y consumo diario se miden en días hábiles, 5 por semana.
 */
const SEMANAS_MAX = 26;
const SEMANAS_MIN = 8;
const DIAS_HISTORIAL = 60;
const DIAS_HABILES = 5;
const DEMORAS_POR_PEDIDO = 3;
const DIAS_ENTREGA = { min: 0, max: 120, decimales: 0 };
const DIAS_COBERTURA = { min: 1, max: 120, decimales: 0 };
const FACTOR_CONFIANZA = { 90: 1.2816, 95: 1.6449, 98: 2.0537 };

/** Recta ajustada a las ventas semanales y[0..n-1], con n >= 3: nivel medio, pendiente y desvío de los residuos. */
function ajustarVentas_(y) {
  const n = y.length;
  const media = y.reduce((a, v) => a + v, 0) / n;
  const centro = (n - 1) / 2;
  const sxx = (n * (n * n - 1)) / 12;
  const b = y.reduce((a, v, i) => a + (i - centro) * (v - media), 0) / sxx;
  const sse = y.reduce((a, v, i) => a + Math.pow(v - media - b * (i - centro), 2), 0);
  return { n, media: redondear_(media, 4), b: redondear_(b, 5), s: redondear_(Math.sqrt(sse / (n - 2)), 4) };
}

/** Venta esperada en los próximos `dias` hábiles y su desvío, incluida la incertidumbre de la propia recta. Una tendencia en baja se corta en cero. */
function pronosticar_(m, dias) {
  const h = dias / DIAS_HABILES;
  const inicio = m.media + m.b * (m.n / 2); // valor de la recta hoy, al terminar la última semana
  const fin = inicio + m.b * h;
  let total = ((inicio + fin) / 2) * h;
  if (inicio <= 0 && fin <= 0) total = 0;
  else if (fin < 0) total = (inicio * inicio) / (-2 * m.b);
  else if (inicio < 0) total = (fin * fin) / (2 * m.b);
  const lejos = (m.n + h) / 2;
  const sxx = (m.n * (m.n * m.n - 1)) / 12;
  return { venta: total, desvio: m.s * Math.sqrt(h + h * h * (1 / m.n + (lejos * lejos) / sxx)) };
}

/**
 * Punto de reposición y stock objetivo. calc: { venta, margen, ventaTotal, margenTotal } o null si falta historial.
 * Se comparte con el navegador, para probar un stock mínimo antes de guardarlo.
 */
function reposicionDe_(calc, minimo, general, entero) {
  const arriba = (n) => (entero ? Math.ceil(n - 1e-6) : Math.ceil(n * 10 - 1e-6) / 10) || 0;
  if (!calc) {
    const base = minimo !== null ? minimo : general;
    return { punto: base, objetivo: base === null ? null : redondear_(base * 2, 3) };
  }
  const punto = arriba(calc.venta + Math.max(minimo || 0, calc.margen));
  const objetivo = arriba(calc.ventaTotal + Math.max(minimo || 0, calc.margenTotal));
  return punto || minimo !== null ? { punto, objetivo } : { punto: null, objetivo: null };
}

/** Los litros y kilos admiten fracción; el resto se compra entero. */
function seFracciona_(unidadBase) { return unidadBase === 'kg' || unidadBase === 'litro'; }

function claveDemanda_(empresaId) { return 'DEMANDA_' + empresaId; }

/** Recta de cada producto. Cambia una vez por día, así que se guarda en caché; una venta anulada o importada la descarta. */
function demanda_(ctx) {
  if (ctx.demanda) return ctx.demanda;
  const cache = CacheService.getScriptCache();
  const marca = VERSION_APP + '|' + ctx.hoy;
  const guardada = cache.get(claveDemanda_(ctx.empresaId));
  if (guardada) {
    const g = JSON.parse(guardada);
    if (g.marca === marca) return (ctx.demanda = g.productos);
  }
  const ayer = sumarDias_(ctx.hoy, -1);
  const atras = {}, fechas = {};
  let primera = null;
  ctx.db.filas('Ventas').forEach((v) => {
    if (v.estado !== 'CONFIRMADA' || v.fecha > ayer) return;
    fechas[v.ventaId] = v.fecha;
    if (!primera || v.fecha < primera) primera = v.fecha;
    if (!(v.fecha in atras)) atras[v.fecha] = Math.floor(diasEntre_(v.fecha, ayer) / 7);
  });
  const ventas = {}, desde = {};
  ctx.db.filas('VentasDetalle').forEach((d) => {
    const f = fechas[d.ventaId];
    if (!f) return;
    if (!desde[d.productoId] || f < desde[d.productoId]) desde[d.productoId] = f;
    if (atras[f] >= SEMANAS_MAX) return;
    const s = ventas[d.productoId] = ventas[d.productoId] || {};
    s[atras[f]] = (s[atras[f]] || 0) + d.cantidadBase;
  });
  ctx.db.filas('MovStock').forEach((m) => { if (!desde[m.productoId] || m.fecha < desde[m.productoId]) desde[m.productoId] = m.fecha; });
  const productos = {};
  ctx.db.filas('Productos').forEach((p) => {
    if (!desde[p.productoId] || desde[p.productoId] > ayer) return;
    const dias = diasEntre_(desde[p.productoId], ctx.hoy);
    if (dias < DIAS_HISTORIAL || !primera) { productos[p.productoId] = { dias }; return; }
    const inicio = desde[p.productoId] < primera ? primera : desde[p.productoId];
    const n = Math.min(SEMANAS_MAX, Math.floor((diasEntre_(inicio, ayer) + 1) / 7));
    const y = [];
    for (let k = n - 1; k >= 0; k--) y.push((ventas[p.productoId] || {})[k] || 0);
    // Con la empresa recién empezando a registrar ventas, las semanas anteriores no son ventas en cero: son datos que faltan.
    productos[p.productoId] = n < SEMANAS_MIN ? { dias } : Object.assign({ dias }, ajustarVentas_(y));
  });
  const texto = JSON.stringify({ marca, productos });
  if (texto.length < 90000) cache.put(claveDemanda_(ctx.empresaId), texto, 21600);
  return (ctx.demanda = productos);
}

/** Tras confirmar una escritura: si tocó ventas de días anteriores, el historial guardado deja de valer. */
function revisarDemanda_(ctx) {
  const vieja = ctx.tx.altas.some((a) => a.tabla === 'Ventas' && a.fila.fecha < ctx.hoy) || Array.from(ctx.tx.cambios.values()).some((c) => c.tabla === 'Ventas');
  if (vieja) CacheService.getScriptCache().remove(claveDemanda_(ctx.empresaId));
}

/** Días hábiles que tarda un proveedor y para cuántos tiene que alcanzar cada pedido. Un viaje largo se compensa trayendo más. */
function plazos_(ctx, prv) {
  const c = ctx.config.reposicion;
  const propia = prv && prv.diasEntrega !== null && prv.diasEntrega !== undefined ? prv.diasEntrega : c.diasEntrega;
  // El stock se mira una vez por día: aun si se retira en el acto, pasa un día.
  const demora = Math.max(1, propia);
  return { demora, cobertura: Math.max(c.diasCobertura, DEMORAS_POR_PEDIDO * demora) };
}

/** Reposición de un producto: { punto, objetivo, calc, dias (desde el primer movimiento), semanas, diario, tendencia }. */
function reposicion_(ctx, p) {
  const prv = p.proveedorId ? ctx.db.porId('Proveedores', p.proveedorId) : null;
  const m = demanda_(ctx)[p.productoId] || { dias: 0 };
  let calc = null;
  if (m.media !== undefined) {
    const { demora, cobertura } = plazos_(ctx, prv);
    const z = FACTOR_CONFIANZA[ctx.config.reposicion.confianza];
    const corto = pronosticar_(m, demora), largo = pronosticar_(m, demora + cobertura);
    calc = { venta: redondear_(corto.venta, 3), margen: redondear_(z * corto.desvio, 3), ventaTotal: redondear_(largo.venta, 3), margenTotal: redondear_(z * largo.desvio, 3) };
  }
  const general = ctx.db.porId('Stock', p.productoId) ? ctx.config.inventario.umbralGeneral : null;
  const r = Object.assign(reposicionDe_(calc, p.stockMinimo, general, !seFracciona_(p.unidadBase)), { calc, dias: m.dias });
  if (calc) { r.semanas = m.n; r.diario = redondear_(m.media / DIAS_HABILES, 2); r.tendencia = redondear_(m.b / DIAS_HABILES, 3); }
  return r;
}

/* ---- Pedidos sugeridos ---- */

const DIAS_PEDIDO_VIGENTE = 30;

/**
 * Mercadería que ya se pidió y no llegó, en unidad base: lo pendiente de recibir en Ingresos y los pedidos sin descartar.
 * Un pedido enviado deja de contar cuando se registra un ingreso posterior con ese producto, o a los 30 días.
 */
function enCamino_(ctx) {
  const r = {};
  const sumar = (id, n) => { if (n > 0) r[id] = redondear_((r[id] || 0) + n, 3); };
  const ingresos = {}, ultimo = {};
  ctx.db.filas('Ingresos').forEach((i) => { if (i.estado === 'CONFIRMADO') ingresos[i.ingresoId] = i; });
  ctx.db.filas('IngresosDetalle').forEach((d) => {
    const i = ingresos[d.ingresoId];
    if (!i) return;
    if (!ultimo[d.productoId] || i.fechaHora > ultimo[d.productoId]) ultimo[d.productoId] = i.fechaHora;
    sumar(d.productoId, d.cantidadBase - d.recibidaBase - (d.canceladaBase || 0));
  });
  const limite = sumarDias_(ctx.hoy, -DIAS_PEDIDO_VIGENTE);
  const pedidos = {};
  ctx.db.filas('Pedidos').forEach((p) => { if (p.estado !== 'DESCARTADO' && !(p.estado === 'ENVIADO' && p.fecha < limite)) pedidos[p.pedidoId] = p; });
  ctx.db.filas('PedidosDetalle').forEach((d) => {
    const p = pedidos[d.pedidoId];
    if (!p || d.estado !== 'ACTIVO' || (p.estado === 'ENVIADO' && ultimo[d.productoId] >= p.enviadoEn)) return;
    sumar(d.productoId, d.cantidad * d.factor);
  });
  return r;
}

/** Cómo se compró la última vez; si nunca se compró, el pack más chico; si no tiene packs, la unidad base. */
function presentacionDeCompra_(ctx) {
  const ultima = {}, chica = {};
  ['PedidosDetalle', 'IngresosDetalle'].forEach((t) => ctx.db.filas(t).forEach((d) => { ultima[d.productoId] = d.presentacionId || ''; }));
  ctx.db.filas('Presentaciones').forEach((x) => {
    if (x.estado === 'ACTIVO' && x.factor > 1 && (!chica[x.productoId] || x.factor < chica[x.productoId].factor)) chica[x.productoId] = x;
  });
  return (p) => {
    const id = ultima[p.productoId];
    if (id === '' || id === ALTERNATIVA) return null;
    const x = id && ctx.db.porId('Presentaciones', id);
    return x && x.estado === 'ACTIVO' ? x : chica[p.productoId] || null;
  };
}

/**
 * Lo que hay que reponer, agrupado por proveedor. No guarda ni envía nada: es el borrador que la persona ajusta.
 * Si hay que ir a un proveedor, se suman sus otros productos que llegarían al punto de reposición antes de la mitad de lo que
 * cubre un pedido: así el viaje no es por un solo artículo ni hay que repetirlo a los pocos días.
 */
function sugerirPedidos_(ctx) {
  const camino = enCamino_(ctx);
  const compra = presentacionDeCompra_(ctx);
  const grupos = {}, sinProveedor = [];
  ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO').forEach((p) => {
    const r = reposicion_(ctx, p);
    if (r.punto === null) return;
    const s = ctx.db.porId('Stock', p.productoId);
    // Un stock negativo es un error de registro, no mercadería que falte comprar.
    const disponible = redondear_(Math.max(0, s ? s.cantidad : 0) + (camino[p.productoId] || 0), 3);
    const falta = redondear_(r.objetivo - disponible, 3);
    const cerca = r.calc ? (r.calc.ventaTotal - r.calc.venta) / 2 : 0;
    const completa = disponible > r.punto;
    if (disponible > r.punto + cerca || !(falta > 0)) return;
    const x = compra(p);
    const cantidad = falta / (x ? x.factor : 1);
    const item = {
      productoId: p.productoId, nombre: p.nombre, marca: p.marca, stock: s ? s.cantidad : 0, contado: !!s, camino: camino[p.productoId] || 0, punto: r.punto, objetivo: r.objetivo,
      porVentas: !!r.calc, completa, falta, presentacionId: x ? x.presentacionId : null, cantidad: !x && seFracciona_(p.unidadBase) ? falta : Math.ceil(cantidad - 1e-6)
    };
    const prv = p.proveedorId ? ctx.db.porId('Proveedores', p.proveedorId) : null;
    if (prv && prv.estado === 'ACTIVO') (grupos[prv.proveedorId] = grupos[prv.proveedorId] || []).push(item);
    else if (!completa) sinProveedor.push(item);
  });
  const base = prepararPedido_(ctx);
  return { textos: base.textos, proveedores: base.proveedores.filter((p) => grupos[p.proveedorId] && grupos[p.proveedorId].some((i) => !i.completa))
    .map((p) => Object.assign({ items: grupos[p.proveedorId].sort((a, b) => a.completa - b.completa) }, plazos_(ctx, ctx.db.porId('Proveedores', p.proveedorId)), p)), sinProveedor };
}
