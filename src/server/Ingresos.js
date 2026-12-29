/**
 * Ingresos de mercadería y proveedores. Reglas:
 *  1. El stock sube solo por lo efectivamente recibido, en unidad base. La recepción puede ser parcial y completarse después.
 *  2. Total = productos − descuento + gastos adicionales (flete, combustible). El pago sale de los medios elegidos; el resto queda como deuda.
 *  3. El flete y demás adicionales se pagan y quedan registrados, pero NO forman parte del costo de ningún producto: los cubre el margen.
 *     Cada uno figura además en Gastos como gasto operativo vinculado al ingreso. Ese gasto no mueve dinero: ya salió con el pago del ingreso.
 *     El descuento sí se reparte entre las líneas por valor, con suma exacta al centavo.
 *  4. Costo final por unidad base = (importe − descuento) ÷ cantidad en unidad base. Sin costo cargado, queda sin calcular.
 *  5. Al recibir, el costo del producto pasa a ser el último o el promedio ponderado (Configuración). No es un gasto operativo.
 */
function accionesIngresos_() {
  const e = { ambito: 'empresa', escribe: true };
  return {
    'ingresos.listar': { ambito: 'empresa', permiso: 'ingresos.ver', fn: listarIngresos_ },
    'ingresos.detalle': { ambito: 'empresa', permiso: 'ingresos.ver', fn: detalleIngreso_ },
    'ingresos.confirmar': Object.assign({ permiso: 'ingresos.crear', fn: confirmarIngreso_ }, e),
    'ingresos.recibir': Object.assign({ permiso: 'ingresos.crear', fn: recibirPendiente_ }, e),
    'ingresos.anular': Object.assign({ permiso: 'ingresos.anular', fn: anularIngreso_ }, e),
    'proveedores.listar': { ambito: 'empresa', permiso: 'ingresos.ver', fn: listarProveedores_ },
    'proveedores.guardar': Object.assign({ permiso: 'ingresos.crear', fn: guardarProveedor_ }, e),
    'proveedores.cuenta': { ambito: 'empresa', permiso: 'ingresos.ver', fn: cuentaProveedor_ },
    'proveedores.pagar': Object.assign({ permiso: 'proveedores.pagar', fn: pagarProveedor_ }, e),
    'proveedores.anularPago': Object.assign({ permiso: 'ingresos.anular', fn: anularPagoProveedor_ }, e)
  };
}

/* ---- Proveedores ---- */

/** Deuda con cada proveedor, en centavos, reconstruida desde sus movimientos. */
function deudasProveedores_(ctx) {
  const r = {};
  ctx.db.filas('MovProveedores').forEach((m) => { r[m.proveedorId] = (r[m.proveedorId] || 0) + cent_(m.importe); });
  return r;
}

function listarProveedores_(ctx) {
  const deudas = deudasProveedores_(ctx);
  return ctx.db.filas('Proveedores').map((p) => Object.assign({}, p, { saldo: pesos_(deudas[p.proveedorId] || 0) }));
}

function guardarProveedor_(ctx, datos) {
  const previo = datos.proveedorId ? ctx.db.porId('Proveedores', datos.proveedorId) : null;
  if (datos.proveedorId && !previo) throw new ErrorApp('NO_ENCONTRADO', 'El proveedor no existe.');
  const p = {
    nombre: texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 120 }), cuit: texto_(datos.cuit, 'CUIT', { max: 20 }),
    telefono: texto_(datos.telefono, 'Teléfono', { max: 40 }), email: datos.email ? email_(datos.email) : null, direccion: texto_(datos.direccion, 'Dirección'),
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado'),
    diasEntrega: numero_(datos.diasEntrega, 'Demora de entrega', DIAS_ENTREGA)
  };
  if (ctx.db.filas('Proveedores').some((x) => x !== previo && normalizar_(x.nombre) === normalizar_(p.nombre))) throw new ErrorApp('DUPLICADO', 'Ya existe un proveedor con ese nombre.');
  if (previo) {
    if (datos.version !== previo.version) throw new ErrorApp('CONFLICTO', 'Otra persona modificó este proveedor. Volvé a abrirlo antes de guardar.');
    const dif = diferencias_(previo, p) || fallo_('No hay cambios para guardar.');
    ctx.tx.actualizar('Proveedores', previo.proveedorId, Object.assign({ version: previo.version + 1, modificadoEn: ctx.ahora }, p));
    ctx.tx.auditar('PROVEEDOR_MODIFICADO', 'Proveedor', previo.proveedorId, dif.antes, dif.despues);
    return { proveedorId: previo.proveedorId };
  }
  const proveedorId = nuevoId_('prv');
  ctx.tx.insertar('Proveedores', Object.assign({ proveedorId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, p));
  ctx.tx.auditar('PROVEEDOR_CREADO', 'Proveedor', proveedorId, null, p);
  return { proveedorId };
}

/** importe con signo: positivo aumenta lo que se le debe. */
function moverProveedor_(ctx, proveedorId, tipo, importe, refTipo, refId, detalle, fecha) {
  ctx.tx.insertar('MovProveedores', {
    movProveedorId: nuevoId_('mpr'), fecha: fecha || ctx.hoy, fechaHora: ctx.ahora, proveedorId, tipo, importe, refTipo, refId, detalle: detalle || null,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
}

function cuentaProveedor_(ctx, datos) {
  const p = ctx.db.porId('Proveedores', datos.proveedorId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El proveedor no existe.');
  const movs = ctx.db.filas('MovProveedores').filter((m) => m.proveedorId === p.proveedorId);
  const anulados = {};
  movs.forEach((m) => { if (m.tipo === 'ANULACION_PAGO') anulados[m.refId] = true; });
  let saldo = 0;
  const filas = movs.map((m) => { saldo += cent_(m.importe); return Object.assign({}, m, { saldoPosterior: pesos_(saldo), anulado: !!anulados[m.refId] }); });
  const r = paginar_(filas.reverse(), datos);
  r.proveedor = Object.assign({}, p, { saldo: pesos_(saldo) });
  return r;
}

function pagarProveedor_(ctx, datos) {
  const p = ctx.db.porId('Proveedores', datos.proveedorId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El proveedor no existe.');
  const pagos = validarPagos_(ctx, datos.pagos);
  const total = pesos_(pagos.reduce((a, x) => a + cent_(x.importe), 0));
  if (!total) fallo_('Ingresá el importe pagado.');
  const deuda = deudasProveedores_(ctx)[p.proveedorId] || 0;
  if (cent_(total) > deuda) pedirConfirmacion_(datos, [{ tipo: 'PAGO_MAYOR', mensaje: 'El pago supera la deuda con ' + p.nombre + ' (' + moneda_(pesos_(deuda)) + '): quedará saldo a tu favor.' }]);
  controlarSaldo_(ctx, datos, pagos);
  const id = nuevoId_('ppr');
  pagarConMedios_(ctx, pagos, 'PAGO_PROVEEDOR', id, 'PAGO_PROVEEDOR', p.nombre);
  moverProveedor_(ctx, p.proveedorId, 'PAGO', -total, 'PAGO_PROVEEDOR', id, texto_(datos.observaciones, 'Observaciones'));
  ctx.tx.auditar('PROVEEDOR_PAGADO', 'Proveedor', p.proveedorId, { deuda: pesos_(deuda) }, { total, pagos, pagoId: id });
  return { pagoId: id, saldo: pesos_(deuda - cent_(total)) };
}

function anularPagoProveedor_(ctx, datos) {
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const movs = ctx.db.filas('MovProveedores').filter((m) => m.refTipo === 'PAGO_PROVEEDOR' && m.refId === datos.id);
  if (!movs.length) throw new ErrorApp('NO_ENCONTRADO', 'El pago no existe.');
  if (movs.length > 1) throw new ErrorApp('YA_ANULADO', 'El pago ya estaba anulado.');
  revertirDinero_(ctx, 'PAGO_PROVEEDOR', datos.id);
  moverProveedor_(ctx, movs[0].proveedorId, 'ANULACION_PAGO', -movs[0].importe, 'PAGO_PROVEEDOR', datos.id, motivo);
  ctx.tx.auditar('PAGO_PROVEEDOR_ANULADO', 'Proveedor', movs[0].proveedorId, { importe: -movs[0].importe }, null, motivo);
  return {};
}

function pagarConMedios_(ctx, pagos, refTipo, refId, tipoMov, detalle, fecha) {
  pagos.forEach((p) => {
    ctx.tx.insertar('Pagos', { pagoId: nuevoId_('pag'), refTipo, refId, medioId: p.medioId, importe: p.importe, fecha: fecha || ctx.hoy, fechaHora: ctx.ahora });
    moverDinero_(ctx, p.medioId, tipoMov, -p.importe, refTipo, refId, detalle, fecha);
  });
}

/* ---- Ingresos ---- */

function confirmarIngreso_(ctx, datos) {
  const proveedor = datos.proveedorId ? ctx.db.porId('Proveedores', datos.proveedorId) : null;
  if (datos.proveedorId && (!proveedor || proveedor.estado !== 'ACTIVO')) fallo_('El proveedor no existe o está inactivo.');
  const fecha = fechaOperacion_(ctx, datos.fecha);
  const lineas = lista_(datos.items, 'Productos', 100).map((it) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Línea').productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId, it.pesoUnidad);
    const cantidad = numero_(it.cantidad, 'Cantidad de ' + p.nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 });
    const recibida = it.recibida === undefined || it.recibida === null ? cantidad : numero_(it.recibida, 'Cantidad recibida de ' + p.nombre, { min: 0, decimales: 3 });
    if (recibida > cantidad) fallo_('De ' + p.nombre + ' se recibe más de lo comprado.');
    const costo = numero_(it.costoUnitario, 'Costo de ' + p.nombre, { min: 0, decimales: 4 });
    const cantidadBase = redondear_(cantidad * pres.factor, 3);
    if (!cantidadBase) fallo_('La cantidad de ' + p.nombre + ' es demasiado chica.');
    return {
      producto: p, pres, cantidad, cantidadBase, recibidaBase: recibida === cantidad ? cantidadBase : redondear_(recibida * pres.factor, 3), costo,
      importe: costo === null ? 0 : Math.round(redondear_(cent_(1) * costo * cantidad, 4)), lote: it.lote, vencimiento: it.vencimiento
    };
  });
  if (!lineas.length) fallo_('Agregá al menos un producto.');
  const adicionales = lista_(datos.adicionales || [], 'Gastos adicionales', 10).map((a) => ({
    concepto: texto_(objeto_(a, 'Gasto adicional').concepto, 'Concepto del gasto adicional', { obligatorio: true, max: 60 }), importe: importe_(a.importe, 'Gasto adicional')
  }));
  const subtotal = lineas.reduce((a, l) => a + l.importe, 0);
  const descuento = cent_(numero_(datos.descuento, 'Descuento', { min: 0 }) || 0);
  if (descuento > subtotal) fallo_('El descuento supera el valor de los productos.');
  const extra = adicionales.reduce((a, x) => a + cent_(x.importe), 0);
  const total = subtotal - descuento + extra;
  const desc = repartir_(descuento, lineas.map((l) => l.importe));

  const pagos = validarPagos_(ctx, datos.pagos || []);
  const pagado = pagos.reduce((a, p) => a + cent_(p.importe), 0);
  if (pagado > total) fallo_('Los pagos superan el total del ingreso.');
  const pendiente = total - pagado;
  if (pendiente && !proveedor) fallo_('Para dejar deuda pendiente seleccioná un proveedor registrado.');
  controlarSaldo_(ctx, datos, pagos);

  const ingresoId = nuevoId_('ing');
  const numero = siguienteNumero_(ctx, 'ingreso');
  const nombre = proveedor ? proveedor.nombre : texto_(datos.proveedorNombre, 'Proveedor', { max: 120 }) || 'Proveedor ocasional';
  const completa = lineas.every((l) => l.recibidaBase === l.cantidadBase);
  ctx.tx.insertar('Ingresos', {
    ingresoId, numero, fecha, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: ctx.membresia.nombre,
    proveedorId: proveedor ? proveedor.proveedorId : null, proveedorNombre: nombre, comprobante: texto_(datos.comprobante, 'Remito o factura', { max: 60 }),
    subtotal: pesos_(subtotal), descuento: pesos_(descuento), adicionales: pesos_(extra), adicionalesDetalle: adicionales.length ? JSON.stringify(adicionales) : null,
    total: pesos_(total), pagado: pesos_(pagado), pendiente: pesos_(pendiente),
    recepcion: completa ? 'COMPLETA' : lineas.some((l) => l.recibidaBase) ? 'PARCIAL' : 'PENDIENTE',
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: 'CONFIRMADO', opId: ctx.tx.meta.opId
  });
  lineas.forEach((l, i) => {
    const d = ctx.tx.insertar('IngresosDetalle', {
      detalleId: nuevoId_('ide'), ingresoId, linea: i + 1, productoId: l.producto.productoId, productoNombre: l.producto.nombre,
      presentacionId: l.pres.presentacionId, presentacionNombre: l.pres.nombre, factor: l.pres.factor, cantidad: l.cantidad, cantidadBase: l.cantidadBase,
      recibidaBase: 0, canceladaBase: 0, costoUnitario: l.costo, importe: pesos_(l.importe), descuento: pesos_(desc[i]),
      costoFinalBase: l.costo === null ? null : redondear_(pesos_(l.importe - desc[i]) / l.cantidadBase, 4)
    });
    if (l.recibidaBase) recibirLinea_(ctx, d, l.recibidaBase, l.lote, l.vencimiento);
  });
  adicionales.forEach((a) => ctx.tx.insertar('Gastos', {
    gastoId: nuevoId_('gas'), fecha, fechaHora: ctx.ahora, categoriaId: CATEGORIA_FLETES.id, concepto: a.concepto + ' · Ingreso ' + numero, importe: a.importe,
    observaciones: nombre, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId, refTipo: 'INGRESO', refId: ingresoId
  }));
  pagarConMedios_(ctx, pagos, 'INGRESO', ingresoId, 'PAGO_INGRESO', 'Ingreso ' + numero + ' · ' + nombre, fecha);
  if (pendiente) moverProveedor_(ctx, proveedor.proveedorId, 'CARGO', pesos_(pendiente), 'INGRESO', ingresoId, 'Ingreso ' + numero, fecha);
  ctx.tx.auditar('INGRESO_CONFIRMADO', 'Ingreso', ingresoId, null, { numero, proveedor: nombre, total: pesos_(total), pagado: pesos_(pagado), pendiente: pesos_(pendiente), recepcionCompleta: completa });
  return { ingresoId, numero, total: pesos_(total), pagado: pesos_(pagado), pendiente: pesos_(pendiente), recepcionCompleta: completa };
}

/** Suma stock, crea el lote si corresponde y actualiza el costo del producto. d puede ser una fila recién insertada. */
function recibirLinea_(ctx, d, cantidadBase, lote, vencimiento) {
  const p = ctx.db.porId('Productos', d.productoId);
  const vence = vencimiento ? fechaValida_(vencimiento, 'Vencimiento de ' + p.nombre) : null;
  const codigo = texto_(lote, 'Lote', { max: 40 });
  if (p.controlaVencimiento && !vence) fallo_('Indicá el vencimiento de ' + p.nombre + '.');
  const loteId = p.controlaVencimiento ? crearLote_(ctx, p, cantidadBase, codigo, vence, d.ingresoId) : null;
  actualizarCosto_(ctx, p, cantidadBase, d.costoFinalBase);
  moverStock_(ctx, {
    producto: p, tipo: 'INGRESO', cantidad: redondear_(cantidadBase / d.factor, 3), unidad: d.presentacionNombre, factor: d.factor, cantidadBase,
    refTipo: 'INGRESO', refId: d.ingresoId, costoUnitario: d.costoFinalBase
  });
  ctx.tx.insertar('Recepciones', {
    recepcionId: nuevoId_('rec'), ingresoId: d.ingresoId, detalleId: d.detalleId, productoId: p.productoId, cantidadBase, loteId, fecha: ctx.hoy, fechaHora: ctx.ahora,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
  d.recibidaBase = redondear_(d.recibidaBase + cantidadBase, 3);
  if (d._fila) ctx.tx.actualizar('IngresosDetalle', d.detalleId, { recibidaBase: d.recibidaBase });
}

function actualizarCosto_(ctx, p, cantidad, costo) {
  const metodo = ctx.config.compras.actualizarCosto;
  if (costo === null || metodo === 'NO') return;
  let nuevo = costo;
  const stock = Math.max(0, (ctx.db.porId('Stock', p.productoId) || { cantidad: 0 }).cantidad);
  if (metodo === 'PROMEDIO' && p.costo !== null && stock) nuevo = redondear_((stock * p.costo + cantidad * costo) / (stock + cantidad), 4);
  if (nuevo === p.costo) return;
  const antes = p.costo;
  ctx.tx.actualizar('Productos', p.productoId, { costo: nuevo, version: p.version + 1, modificadoEn: ctx.ahora });
  ctx.tx.auditar('COSTO_ACTUALIZADO', 'Producto', p.productoId, { costo: antes }, { costo: nuevo, metodo }, 'Ingreso de mercadería');
}

/** items: [{ detalleId, cantidadBase, lote, vencimiento }]. cancelarResto cierra lo que no va a llegar. */
function recibirPendiente_(ctx, datos) {
  const ing = ctx.db.porId('Ingresos', datos.ingresoId);
  if (!ing || ing.estado !== 'CONFIRMADO') throw new ErrorApp('NO_ENCONTRADO', 'El ingreso no existe o está anulado.');
  const suyas = ctx.db.filas('IngresosDetalle').filter((d) => d.ingresoId === ing.ingresoId);
  const falta = (d) => redondear_(d.cantidadBase - d.recibidaBase - (d.canceladaBase || 0), 3);
  const recibidos = lista_(datos.items || [], 'Productos', 100).map((it) => {
    const d = suyas.find((x) => x.detalleId === objeto_(it, 'Línea').detalleId) || fallo_('La línea no pertenece al ingreso.');
    const cantidad = numero_(it.cantidadBase, 'Cantidad recibida de ' + d.productoNombre, { obligatorio: true, mayorQue: 0, decimales: 3 });
    if (cantidad > falta(d)) fallo_('De ' + d.productoNombre + ' faltan recibir ' + falta(d) + '.');
    recibirLinea_(ctx, d, cantidad, it.lote, it.vencimiento);
    return [d.productoId, cantidad];
  });
  const cancelados = [];
  if (datos.cancelarResto === true) {
    suyas.filter((d) => falta(d) > 0).forEach((d) => {
      cancelados.push([d.productoId, falta(d)]);
      ctx.tx.actualizar('IngresosDetalle', d.detalleId, { canceladaBase: redondear_((d.canceladaBase || 0) + falta(d), 3) });
    });
  }
  if (!recibidos.length && !cancelados.length) fallo_('Indicá qué se recibió.');
  const recepcion = suyas.some((d) => falta(d) > 0) ? 'PARCIAL' : suyas.some((d) => d.canceladaBase) ? 'CERRADA' : 'COMPLETA';
  const antes = ing.recepcion;
  ctx.tx.actualizar('Ingresos', ing.ingresoId, { recepcion });
  ctx.tx.auditar('INGRESO_RECIBIDO', 'Ingreso', ing.ingresoId, { recepcion: antes }, { recepcion, 'recibido: producto, cantidad': recibidos, 'cancelado: producto, cantidad': cancelados });
  return { recepcion };
}

function anularIngreso_(ctx, datos) {
  const ing = ctx.db.porId('Ingresos', datos.id);
  const { motivo } = marcarAnulado_(ctx, 'Ingresos', datos, 'INGRESO_ANULADO', 'Ingreso');
  ctx.db.filas('IngresosDetalle').filter((d) => d.ingresoId === ing.ingresoId && d.recibidaBase).forEach((d) => {
    moverStock_(ctx, {
      producto: ctx.db.porId('Productos', d.productoId), tipo: 'ANULACION_INGRESO', cantidad: -redondear_(d.recibidaBase / d.factor, 3), unidad: d.presentacionNombre,
      factor: d.factor, cantidadBase: -d.recibidaBase, refTipo: 'INGRESO', refId: ing.ingresoId, motivo, costoUnitario: d.costoFinalBase, sinLotes: true
    });
  });
  revertirLotes_(ctx, 'INGRESO', ing.ingresoId);
  ctx.db.filas('Gastos').filter((g) => g.refTipo === 'INGRESO' && g.refId === ing.ingresoId && g.estado === 'CONFIRMADO').forEach((g) => {
    ctx.tx.actualizar('Gastos', g.gastoId, { estado: 'ANULADO', anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo });
  });
  revertirDinero_(ctx, 'INGRESO', ing.ingresoId);
  if (ing.pendiente) moverProveedor_(ctx, ing.proveedorId, 'ANULACION_CARGO', -ing.pendiente, 'INGRESO', ing.ingresoId, 'Ingreso ' + ing.numero);
  return { ingresoId: ing.ingresoId };
}

function listarIngresos_(ctx, datos) {
  const q = normalizar_(datos.q);
  const filas = filtrarFechas_(ctx.db.filas('Ingresos'), datos).filter((i) => (!datos.estado || i.estado === datos.estado) &&
    (!datos.recepcion || (i.estado === 'CONFIRMADO' && (datos.recepcion === 'PENDIENTE' ? i.recepcion === 'PENDIENTE' || i.recepcion === 'PARCIAL' : i.recepcion === datos.recepcion))) &&
    (!q || normalizar_([i.numero, i.proveedorNombre, i.comprobante].join(' ')).indexOf(q) >= 0)).reverse();
  const r = paginar_(filas, datos);
  const vigentes = filas.filter((i) => i.estado === 'CONFIRMADO');
  r.totales = { ingresos: vigentes.length, adicionales: pesos_(vigentes.reduce((a, i) => a + cent_(i.adicionales), 0)), total: pesos_(vigentes.reduce((a, i) => a + cent_(i.total), 0)), pendiente: pesos_(vigentes.reduce((a, i) => a + cent_(i.pendiente), 0)) };
  return r;
}

function detalleIngreso_(ctx, datos) {
  const i = ctx.db.porId('Ingresos', datos.ingresoId);
  if (!i) throw new ErrorApp('NO_ENCONTRADO', 'El ingreso no existe.');
  const medios = nombresLista_(ctx, 'mediosPago');
  const usuarios = mapaUsuarios_(ctx);
  const nombres = {};
  const lineas = ctx.db.filas('IngresosDetalle').filter((d) => d.ingresoId === i.ingresoId).map((d) => {
    const p = ctx.db.porId('Productos', d.productoId);
    nombres[d.detalleId] = d.productoNombre;
    return Object.assign({}, d, { faltaBase: redondear_(d.cantidadBase - d.recibidaBase - (d.canceladaBase || 0), 3), controlaVencimiento: !!p.controlaVencimiento, unidadBase: p.unidadBase });
  });
  return {
    ingreso: Object.assign({}, i, { adicionalesDetalle: JSON.parse(i.adicionalesDetalle || '[]'), anuladaPorNombre: usuarios[i.anuladaPor] || null }), lineas,
    pagos: ctx.db.filas('Pagos').filter((p) => p.refId === i.ingresoId).map((p) => ({ medio: medios[p.medioId], importe: p.importe })),
    recepciones: ctx.db.filas('Recepciones').filter((r) => r.ingresoId === i.ingresoId).map((r) => {
      const l = r.loteId ? ctx.db.porId('Lotes', r.loteId) : null;
      return { producto: nombres[r.detalleId], cantidadBase: r.cantidadBase, fecha: r.fecha, usuario: usuarios[r.usuarioId] || '', lote: l && l.codigo, vencimiento: l && l.vencimiento };
    })
  };
}
