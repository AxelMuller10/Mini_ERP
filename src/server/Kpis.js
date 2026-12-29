/** Indicadores filtrables por período, categoría y canal. Todo sale de operaciones registradas; lo que falta se informa como faltante. */
function accionesKpis_() {
  return { 'kpis.resumen': { ambito: 'empresa', permiso: 'kpis.ver', fn: kpis_ } };
}

function diasEntre_(desde, hasta) { return Math.round((new Date(hasta + 'T00:00:00Z') - new Date(desde + 'T00:00:00Z')) / 86400000); }

/** Tramos del gráfico: por día hasta 31 días, por semana hasta 182, después por mes. Incluye los tramos sin ventas. */
function tramos_(desde, hasta) {
  const dias = diasEntre_(desde, hasta) + 1;
  const paso = dias <= 31 ? 'DIA' : dias <= 182 ? 'SEMANA' : 'MES';
  const r = [];
  for (let f = desde; f <= hasta;) {
    let fin = f;
    if (paso === 'SEMANA') fin = sumarDias_(f, 6);
    if (paso === 'MES') fin = sumarDias_(sumarDias_(f.slice(0, 8) + '01', 32).slice(0, 8) + '01', -1);
    r.push({ desde: f, hasta: fin < hasta ? fin : hasta });
    f = sumarDias_(fin, 1);
  }
  return { paso, tramos: r };
}

function kpis_(ctx, datos) {
  const hasta = datos.hasta ? fechaValida_(datos.hasta, 'Hasta') : ctx.hoy;
  const desde = datos.desde ? fechaValida_(datos.desde, 'Desde') : hasta.slice(0, 8) + '01';
  if (desde > hasta) fallo_('La fecha Hasta es anterior a Desde.');
  const dias = diasEntre_(desde, hasta) + 1;
  if (dias > 731) fallo_('Elegí un período de hasta dos años.');
  const canal = datos.canalId || null;
  const categorias = {};
  ctx.db.filas('Categorias').forEach((c) => { categorias[c.categoriaId] = c; });
  if (datos.categoriaId && !categorias[datos.categoriaId]) fallo_('Categoría inexistente.');
  const raiz = (id) => { const c = categorias[id]; return c ? c.padreId || c.categoriaId : null; };
  const enCategoria = (p) => !datos.categoriaId || (p && (p.categoriaId === datos.categoriaId || raiz(p.categoriaId) === datos.categoriaId));
  const verCostos = ctx.puede('costos.ver');

  // Período anterior: la misma cantidad de días, inmediatamente antes.
  const antHasta = sumarDias_(desde, -1);
  const antDesde = sumarDias_(desde, -dias);
  const ventas = {};
  ctx.db.filas('Ventas').forEach((v) => {
    if (v.estado === 'CONFIRMADA' && v.fecha >= antDesde && v.fecha <= hasta && (!canal || v.canalId === canal)) ventas[v.ventaId] = v;
  });
  const { paso, tramos } = tramos_(desde, hasta);
  const serie = tramos.map((t) => ({ desde: t.desde, hasta: t.hasta, actual: 0, anterior: 0, descuentos: 0, margen: 0 }));
  const indice = (fecha) => { for (let i = 0; i < tramos.length; i++) if (fecha <= tramos[i].hasta) return i; return -1; };

  const t = { actual: 0, anterior: 0, bruto: 0, descuentos: 0, conCosto: 0, sinCosto: 0, costo: 0 };
  const conVenta = {}, porProducto = {}, porCategoria = {};
  ctx.db.filas('VentasDetalle').forEach((d) => {
    const v = ventas[d.ventaId];
    if (!v) return;
    const p = ctx.db.porId('Productos', d.productoId);
    if (!enCategoria(p)) return;
    const neto = cent_(d.neto);
    if (v.fecha < desde) {
      t.anterior += neto;
      serie[indice(sumarDias_(v.fecha, dias))].anterior += neto;
      return;
    }
    const s = serie[indice(v.fecha)];
    const dto = cent_(d.descuentoLinea) + cent_(d.descuentoGlobal);
    conVenta[d.ventaId] = true;
    t.actual += neto; s.actual += neto;
    t.bruto += neto + dto; t.descuentos += dto; s.descuentos += dto;
    const x = porProducto[d.productoId] = porProducto[d.productoId] || { neto: 0, cantidad: 0, margen: 0, sinCosto: false };
    x.neto += neto;
    x.cantidad += d.cantidadBase;
    if (d.costoUnitario === null) { t.sinCosto += neto; x.sinCosto = true; } else {
      const costo = Math.round(cent_(1) * d.costoUnitario * d.cantidadBase);
      t.conCosto += neto; t.costo += costo; x.margen += neto - costo; s.margen += neto - costo;
    }
    const c = raiz(p && p.categoriaId) || '';
    porCategoria[c] = (porCategoria[c] || 0) + neto;
  });

  const activos = ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO' && enCategoria(p));
  const stockDe = (p) => ctx.db.porId('Stock', p.productoId);
  const nombre = (p) => p.nombre + (p.marca ? ' · ' + p.marca : '');
  const vendidos = Object.keys(porProducto).map((id) => {
    const p = ctx.db.porId('Productos', id);
    const x = porProducto[id];
    const st = stockDe(p);
    const r = { producto: nombre(p), unidad: p.unidadBase, neto: pesos_(x.neto), cantidad: redondear_(x.cantidad, 3), stock: st ? st.cantidad : null };
    if (verCostos) r.margen = x.sinCosto ? null : pesos_(x.margen);
    return r;
  });
  const conStock = activos.filter((p) => stockDe(p) && stockDe(p).cantidad > 0);
  const inmovil = (p) => (verCostos && p.costo !== null ? pesos_(cent_(p.costo * stockDe(p).cantidad)) : null);

  const medios = {};
  if (!datos.categoriaId) {
    const nombres = nombresLista_(ctx, 'mediosPago');
    ctx.db.filas('Pagos').forEach((p) => {
      if (p.refTipo === 'VENTA' && conVenta[p.refId]) medios[nombres[p.medioId]] = (medios[nombres[p.medioId]] || 0) + cent_(p.importe);
    });
    const cuenta = Object.keys(conVenta).reduce((a, id) => a + cent_(ventas[id].pendiente), 0);
    if (cuenta) medios['Cuenta corriente'] = cuenta;
  }
  const lista = (o, clave) => Object.keys(o).map((k) => ({ nombre: clave ? clave(k) : k, importe: pesos_(o[k]) })).sort((a, b) => b.importe - a.importe);

  const alertas = activos.map((p) => { const s = stockDe(p); return { producto: nombre(p), stock: s ? s.cantidad : 0, situacion: situacionStock_(p, s ? s.cantidad : 0, s ? ctx.config.inventario.umbralGeneral : null) }; })
    .filter((a) => a.situacion === 'NEGATIVO' || a.situacion === 'CRITICO').sort((a, b) => a.stock - b.stock);

  const cantidadVentas = Object.keys(conVenta).length;
  const r = {
    desde, hasta, anterior: { desde: antDesde, hasta: antHasta }, paso,
    ventas: { total: pesos_(t.actual), anterior: pesos_(t.anterior), cantidad: cantidadVentas, promedio: cantidadVentas ? pesos_(Math.round(t.actual / cantidadVentas)) : null },
    serie: serie.map((s) => {
      const x = { desde: s.desde, hasta: s.hasta, actual: pesos_(s.actual), anterior: pesos_(s.anterior), descuentos: pesos_(s.descuentos) };
      if (verCostos) x.margen = pesos_(s.margen);
      return x;
    }),
    top: vendidos.slice().sort((a, b) => b.neto - a.neto).slice(0, 10),
    // Rotación del período: lo vendido sobre lo que queda en stock. Baja = menos de la mitad del stock.
    bajaRotacion: vendidos.filter((x) => x.stock > 0 && x.cantidad / x.stock < 0.5).sort((a, b) => a.cantidad / a.stock - b.cantidad / b.stock).slice(0, 10),
    sinMovimiento: conStock.filter((p) => !porProducto[p.productoId]).map((p) => ({ producto: nombre(p), unidad: p.unidadBase, stock: stockDe(p).cantidad, valor: inmovil(p) }))
      .sort((a, b) => (b.valor || 0) - (a.valor || 0) || b.stock - a.stock),
    categorias: lista(porCategoria, (k) => (categorias[k] ? categorias[k].nombre : 'Sin categoría')),
    medios: datos.categoriaId ? null : lista(medios),
    descuentos: { bruto: pesos_(t.bruto), total: pesos_(t.descuentos) },
    alertas: { negativos: alertas.filter((a) => a.situacion === 'NEGATIVO').length, criticos: alertas.filter((a) => a.situacion === 'CRITICO').length, lista: alertas.slice(0, 10) }
  };
  r.sinMovimientoTotal = r.sinMovimiento.length;
  r.sinMovimiento = r.sinMovimiento.slice(0, 10);
  if (verCostos) {
    r.margen = {
      estado: !t.conCosto ? 'NO_DISPONIBLE' : t.sinCosto ? 'PARCIAL' : 'COMPLETO', margen: t.conCosto ? pesos_(t.conCosto - t.costo) : null,
      ventasConCosto: pesos_(t.conCosto), ventasSinCosto: pesos_(t.sinCosto), productosSinCosto: activos.filter((p) => p.costo === null).length
    };
  }
  // Gastos y socios: por mes, los seis meses que terminan en "hasta". No dependen de categoría ni canal.
  const verGastos = ctx.puede('gastos.gestionar'), verSocios = ctx.puede('retiros.gestionar');
  if (verGastos || verSocios) {
    const meses = [];
    for (let i = 0, f = hasta.slice(0, 7); i < 6; i++) { meses.unshift(f); f = sumarDias_(f + '-01', -1).slice(0, 7); }
    const suma = (tabla, m) => sumarVigentes_(ctx.db.filas(tabla).filter((x) => x.fecha.slice(0, 7) === m));
    r.egresos = meses.map((mes) => Object.assign({ mes }, verGastos ? { gastos: suma('Gastos', mes) } : {}, verSocios ? { retiros: suma('Retiros', mes), aportes: suma('Aportes', mes) } : {}));
  }
  return r;
}
