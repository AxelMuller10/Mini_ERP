/** Alertas, lotes y vencimientos. Los movimientos de stock están en Productos.js (moverStock_). */
function accionesInventario_() {
  return {
    'inventario.umbrales': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarUmbrales_ },
    'inventario.alertas': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarAlertas_ },
    'inventario.lotes': { ambito: 'empresa', permiso: 'productos.ver', fn: listarLotes_ }
  };
}

/** Punto de reposición de varios productos a la vez. */
function guardarUmbrales_(ctx, datos) {
  const items = lista_(datos.items, 'Productos', 300);
  const vistos = {};
  items.forEach((it) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Producto').productoId) || fallo_('Producto inexistente.');
    if (vistos[p.productoId]) fallo_('Producto repetido: ' + p.nombre + '.');
    vistos[p.productoId] = true;
    const nuevo = numero_(it.puntoReposicion, 'Avisar en, de ' + p.nombre, { min: 0, decimales: 3 });
    if (nuevo === p.puntoReposicion) return;
    const antes = p.puntoReposicion;
    ctx.tx.actualizar('Productos', p.productoId, { puntoReposicion: nuevo, version: p.version + 1, modificadoEn: ctx.ahora });
    ctx.tx.auditar('UMBRAL_MODIFICADO', 'Producto', p.productoId, { puntoReposicion: antes }, { puntoReposicion: nuevo });
  });
  if (!ctx.tx.auditorias) fallo_('No hay cambios para guardar.');
  return { cambiados: ctx.tx.auditorias };
}

/** Umbral general y días de aviso de vencimiento, sin necesitar permiso para toda la configuración. */
function guardarAlertas_(ctx, datos) {
  return guardarConfig_(ctx, { inventario: { umbralGeneral: datos.umbralGeneral, diasVencimiento: datos.diasVencimiento } }).inventario;
}

function listarLotes_(ctx) {
  const limite = sumarDias_(ctx.hoy, ctx.config.inventario.diasVencimiento);
  return ctx.db.filas('Lotes').filter((l) => l.saldo > 0).map((l) => {
    const p = ctx.db.porId('Productos', l.productoId);
    return {
      loteId: l.loteId, productoId: l.productoId, producto: p.nombre, marca: p.marca, codigo: l.codigo, vencimiento: l.vencimiento, saldo: l.saldo,
      situacion: !l.vencimiento ? 'SIN_FECHA' : l.vencimiento < ctx.hoy ? 'VENCIDO' : l.vencimiento <= limite ? 'POR_VENCER' : 'VIGENTE'
    };
  }).sort((a, b) => ((a.vencimiento || '9999') < (b.vencimiento || '9999') ? -1 : 1));
}

/* ---- Lotes ---- */

function crearLote_(ctx, producto, cantidad, codigo, vencimiento, ingresoId) {
  const loteId = nuevoId_('lot');
  ctx.tx.insertar('Lotes', {
    loteId, productoId: producto.productoId, codigo, vencimiento, cantidadInicial: cantidad, saldo: cantidad, ingresoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora
  });
  anotarLote_(ctx, { loteId, productoId: producto.productoId }, cantidad, 'INGRESO', ingresoId);
  return loteId;
}

function anotarLote_(ctx, lote, cantidad, refTipo, refId) {
  ctx.tx.insertar('MovLotes', {
    movLoteId: nuevoId_('mlo'), loteId: lote.loteId, productoId: lote.productoId, cantidad, refTipo, refId, fechaHora: ctx.ahora, opId: ctx.tx.meta.opId
  });
}

/**
 * Salida FEFO: primero lo que vence antes. Si los lotes no alcanzan (inventario inicial sin lote, stock negativo),
 * el resto sale igual sin lote: el control de vencimientos nunca impide vender.
 */
function consumirLotes_(ctx, producto, cantidad, refTipo, refId) {
  let falta = cantidad;
  ctx.db.filas('Lotes').filter((l) => l.productoId === producto.productoId && l.saldo > 0)
    .sort((a, b) => ((a.vencimiento || '9999') < (b.vencimiento || '9999') ? -1 : 1)).forEach((l) => {
      const toma = Math.min(falta, l.saldo);
      if (!(toma > 0)) return;
      ctx.tx.actualizar('Lotes', l.loteId, { saldo: redondear_(l.saldo - toma, 3), modificadoEn: ctx.ahora });
      anotarLote_(ctx, l, -toma, refTipo, refId);
      falta = redondear_(falta - toma, 3);
    });
}

/** Deshace en los lotes lo que hizo una operación. Un lote ya vendido no queda por debajo de cero. */
function revertirLotes_(ctx, refTipo, refId) {
  ctx.db.filas('MovLotes').filter((m) => m.refTipo === refTipo && m.refId === refId).forEach((m) => {
    const l = ctx.db.porId('Lotes', m.loteId);
    const cambio = Math.max(-m.cantidad, -l.saldo);
    if (!cambio) return;
    ctx.tx.actualizar('Lotes', l.loteId, { saldo: redondear_(l.saldo + cambio, 3), modificadoEn: ctx.ahora });
    anotarLote_(ctx, l, cambio, 'ANULACION_' + refTipo, refId);
  });
}
