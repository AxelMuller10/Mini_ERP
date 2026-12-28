/** Dinero, gastos, retiros de socios y resumen. Cada medio de pago lleva su propio saldo. */
function accionesFinanzas_() {
  const g = { ambito: 'empresa', permiso: 'gastos.gestionar' };
  const r = { ambito: 'empresa', permiso: 'retiros.gestionar' };
  const e = { escribe: true };
  return {
    'caja.movimientos': { ambito: 'empresa', permiso: 'caja.ver', fn: listarCaja_ },
    'caja.mover': { ambito: 'empresa', permiso: 'caja.operar', escribe: true, fn: moverCaja_ },
    'caja.arquear': { ambito: 'empresa', permiso: 'caja.operar', escribe: true, fn: arquearCaja_ },
    'caja.arqueos': { ambito: 'empresa', permiso: 'caja.ver', fn: listarArqueos_ },
    'gastos.listar': Object.assign({}, g, { fn: (c, d) => listarEgresos_(c, d, 'Gastos') }),
    'gastos.registrar': Object.assign({}, g, e, { fn: registrarGasto_ }),
    'gastos.anular': Object.assign({}, g, e, { fn: (c, d) => anularEgreso_(c, d, 'Gastos', 'GASTO') }),
    'retiros.listar': Object.assign({}, r, { fn: listarRetiros_ }),
    'retiros.registrar': Object.assign({}, r, e, { fn: registrarRetiro_ }),
    'retiros.anular': Object.assign({}, r, e, { fn: (c, d) => anularEgreso_(c, d, 'Retiros', 'RETIRO') }),
    'inicio.resumen': { ambito: 'empresa', fn: resumen_ }
  };
}

function nombresLista_(ctx, clave) {
  const r = {};
  ctx.config[clave].forEach((x) => { r[x.id] = x.nombre; });
  return r;
}

function validarPagos_(ctx, pagos) {
  return lista_(pagos, 'Pagos', 10).map((p) => ({
    medioId: elegir_(ctx, 'mediosPago', objeto_(p, 'Pago').medioId, 'Medio de pago').id, importe: importe_(p.importe, 'Importe del pago')
  }));
}

function moverDinero_(ctx, medioId, tipo, importe, refTipo, refId, detalle, fecha) {
  ctx.tx.insertar('MovDinero', {
    movDineroId: nuevoId_('mdi'), fecha: fecha || ctx.hoy, fechaHora: ctx.ahora, medioId, tipo, importe, refTipo, refId, detalle: detalle || null,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
}

function registrarPagos_(ctx, pagos, refTipo, refId, tipoMov, detalle) {
  pagos.forEach((p) => {
    ctx.tx.insertar('Pagos', { pagoId: nuevoId_('pag'), refTipo, refId, medioId: p.medioId, importe: p.importe, fecha: ctx.hoy, fechaHora: ctx.ahora });
    moverDinero_(ctx, p.medioId, tipoMov, p.importe, refTipo, refId, detalle);
  });
}

/** Movimiento compensatorio de cada movimiento original. La anulación lleva la fecha en que se anula. */
function revertirDinero_(ctx, refTipo, refId) {
  ctx.db.filas('MovDinero').filter((m) => m.refTipo === refTipo && m.refId === refId).forEach((m) => {
    moverDinero_(ctx, m.medioId, 'ANULACION_' + m.tipo, -m.importe, refTipo, refId, m.detalle);
  });
}

function listarCaja_(ctx, datos) {
  const medios = nombresLista_(ctx, 'mediosPago');
  const usuarios = mapaUsuarios_(ctx);
  const saldos = saldosCaja_(ctx);
  const filas = filtrarFechas_(ctx.db.filas('MovDinero'), datos).filter((m) => !datos.medioId || m.medioId === datos.medioId).reverse();
  const r = paginar_(filas, datos);
  // El detalle de un retiro solo lo ve quien gestiona retiros.
  const verRetiros = ctx.puede('retiros.gestionar');
  r.filas = r.filas.map((m) => Object.assign({}, m, {
    medio: medios[m.medioId], usuario: usuarios[m.usuarioId] || '', detalle: m.refTipo === 'RETIRO' && !verRetiros ? null : m.detalle
  }));
  r.saldos = ctx.config.mediosPago.filter((x) => x.activo || saldos[x.id]).map((x) => ({ medioId: x.id, medio: x.nombre, saldo: pesos_(saldos[x.id] || 0) }));
  return r;
}

/** Saldo por medio, en centavos. */
function saldosCaja_(ctx) {
  const saldos = {};
  ctx.db.filas('MovDinero').forEach((m) => { saldos[m.medioId] = (saldos[m.medioId] || 0) + cent_(m.importe); });
  return saldos;
}

/** Saldo inicial (una vez por medio), aporte de los socios o pase entre medios (depósito, acreditación de tarjeta). */
function moverCaja_(ctx, datos) {
  const tipo = uno_(datos.tipo, ['SALDO_INICIAL', 'APORTE', 'PASE'], 'Tipo');
  const medio = elegir_(ctx, 'mediosPago', datos.medioId, 'Medio');
  const importe = importe_(datos.importe, 'Importe');
  const detalle = texto_(datos.detalle, 'Detalle');
  const id = nuevoId_('mca');
  if (tipo === 'SALDO_INICIAL' && ctx.db.filas('MovDinero').some((m) => m.medioId === medio.id && m.tipo === 'SALDO_INICIAL')) {
    throw new ErrorApp('DUPLICADO', medio.nombre + ' ya tiene saldo inicial. Para corregirlo hacé un arqueo.');
  }
  if (tipo === 'PASE') {
    const destino = elegir_(ctx, 'mediosPago', datos.destinoId, 'Destino');
    if (destino.id === medio.id) fallo_('Elegí dos medios distintos.');
    moverDinero_(ctx, medio.id, 'PASE', -importe, 'CAJA', id, 'A ' + destino.nombre + (detalle ? ': ' + detalle : ''));
    moverDinero_(ctx, destino.id, 'PASE', importe, 'CAJA', id, 'Desde ' + medio.nombre + (detalle ? ': ' + detalle : ''));
  } else {
    moverDinero_(ctx, medio.id, tipo, importe, 'CAJA', id, detalle);
  }
  ctx.tx.auditar('CAJA_' + tipo, 'Caja', id, null, { medioId: medio.id, destinoId: tipo === 'PASE' ? datos.destinoId : null, importe, detalle });
  return { id };
}

/** Compara lo contado con lo esperado. Con "ajustar", un movimiento lleva el saldo a lo contado; si no, solo queda registrada la diferencia. */
function arquearCaja_(ctx, datos) {
  const saldos = saldosCaja_(ctx);
  const observaciones = texto_(datos.observaciones, 'Observaciones', { max: 500 });
  const vistos = {};
  const items = lista_(datos.items, 'Medios', 30).map((it) => {
    const medio = ctx.config.mediosPago.find((m) => m.id === objeto_(it, 'Medio').medioId) || fallo_('Medio inexistente.');
    if (vistos[medio.id]) fallo_('Medio repetido.');
    vistos[medio.id] = true;
    const contado = numero_(it.contado, 'Saldo real de ' + medio.nombre, { obligatorio: true, min: -1e11 });
    const esperado = pesos_(saldos[medio.id] || 0);
    if (it.esperadoVisto !== esperado) throw new ErrorApp('CONFLICTO', 'Hubo movimientos en ' + medio.nombre + ' mientras contabas. Volvé a abrir el arqueo.');
    return { medio, contado, esperado, diferencia: pesos_(cent_(contado) - cent_(esperado)) };
  });
  if (!items.length) fallo_('Ingresá al menos un saldo.');
  const ajustar = datos.ajustar === true;
  if (ajustar && !observaciones && items.some((x) => x.diferencia)) fallo_('Explicá el motivo del ajuste en Observaciones.');
  items.forEach((x) => {
    const arqueoId = nuevoId_('arq');
    ctx.tx.insertar('Arqueos', {
      arqueoId, fecha: ctx.hoy, fechaHora: ctx.ahora, medioId: x.medio.id, esperado: x.esperado, contado: x.contado, diferencia: x.diferencia,
      ajustado: ajustar && x.diferencia !== 0, observaciones, usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
    });
    if (ajustar && x.diferencia) moverDinero_(ctx, x.medio.id, 'AJUSTE_ARQUEO', x.diferencia, 'ARQUEO', arqueoId, observaciones);
    ctx.tx.auditar('ARQUEO_REGISTRADO', 'Arqueo', arqueoId, { saldo: x.esperado }, { contado: x.contado, diferencia: x.diferencia, ajustado: ajustar }, observaciones);
  });
  return { diferencias: items.map((x) => ({ medio: x.medio.nombre, diferencia: x.diferencia })) };
}

function listarArqueos_(ctx, datos) {
  const medios = nombresLista_(ctx, 'mediosPago');
  const usuarios = mapaUsuarios_(ctx);
  const r = paginar_(filtrarFechas_(ctx.db.filas('Arqueos'), datos).reverse(), datos);
  r.filas = r.filas.map((a) => Object.assign({}, a, { medio: medios[a.medioId], usuario: usuarios[a.usuarioId] || '' }));
  return r;
}

function fechaOperacion_(ctx, v) {
  const f = v ? fechaValida_(v, 'Fecha') : ctx.hoy;
  if (f > ctx.hoy) fallo_('La fecha no puede ser futura.');
  return f;
}

function registrarGasto_(ctx, datos) {
  const gastoId = nuevoId_('gas');
  const g = {
    fecha: fechaOperacion_(ctx, datos.fecha), categoriaId: elegir_(ctx, 'categoriasGasto', datos.categoriaId, 'Categoría').id,
    concepto: texto_(datos.concepto, 'Concepto', { obligatorio: true }), importe: importe_(datos.importe, 'Importe'),
    medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio de pago').id, observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 })
  };
  ctx.tx.insertar('Gastos', Object.assign({ gastoId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, g));
  moverDinero_(ctx, g.medioId, 'GASTO', -g.importe, 'GASTO', gastoId, g.concepto, g.fecha);
  ctx.tx.auditar('GASTO_REGISTRADO', 'Gasto', gastoId, null, g);
  return { gastoId };
}

function registrarRetiro_(ctx, datos) {
  const retiroId = nuevoId_('ret');
  const socio = elegir_(ctx, 'socios', datos.socioId, 'Socio');
  const r = {
    fecha: fechaOperacion_(ctx, datos.fecha), socioId: socio.id, importe: importe_(datos.importe, 'Importe'),
    medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio de pago').id, nota: texto_(datos.nota, 'Nota')
  };
  ctx.tx.insertar('Retiros', Object.assign({ retiroId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, r));
  moverDinero_(ctx, r.medioId, 'RETIRO', -r.importe, 'RETIRO', retiroId, socio.nombre, r.fecha);
  ctx.tx.auditar('RETIRO_REGISTRADO', 'Retiro', retiroId, null, r);
  return { retiroId };
}

function anularEgreso_(ctx, datos, tabla, refTipo) {
  marcarAnulado_(ctx, tabla, datos, refTipo + '_ANULADO', tabla === 'Gastos' ? 'Gasto' : 'Retiro');
  revertirDinero_(ctx, refTipo, datos.id);
  return {};
}

function listarEgresos_(ctx, datos, tabla) {
  const medios = nombresLista_(ctx, 'mediosPago');
  const categorias = nombresLista_(ctx, 'categoriasGasto');
  const socios = nombresLista_(ctx, 'socios');
  const usuarios = mapaUsuarios_(ctx);
  const filas = filtrarFechas_(ctx.db.filas(tabla), datos).sort((a, b) => (a.fecha + a.fechaHora < b.fecha + b.fechaHora ? 1 : -1));
  const r = paginar_(filas, datos);
  r.suma = sumarVigentes_(filas);
  r.filas = r.filas.map((f) => Object.assign({}, f, {
    medio: medios[f.medioId], categoria: categorias[f.categoriaId], socio: socios[f.socioId], usuario: usuarios[f.usuarioId] || ''
  }));
  return r;
}

function sumarVigentes_(filas) {
  return pesos_(filas.filter((f) => f.estado === 'CONFIRMADO').reduce((a, f) => a + cent_(f.importe), 0));
}

/** Acumulado, período filtrado y serie mensual por socio, con la diferencia entre el que más y el que menos retiró. */
function listarRetiros_(ctx, datos) {
  const r = listarEgresos_(ctx, datos, 'Retiros');
  const todos = ctx.db.filas('Retiros');
  const periodo = filtrarFechas_(todos, datos);
  const meses = [];
  for (let i = 0, f = ctx.hoy.slice(0, 7); i < 6; i++) { meses.unshift(f); f = sumarDias_(f + '-01', -1).slice(0, 7); }
  r.socios = ctx.config.socios.filter((s) => s.activo || todos.some((x) => x.socioId === s.id)).map((s) => {
    const suyos = (l) => l.filter((x) => x.socioId === s.id);
    return {
      socio: s.nombre, acumulado: sumarVigentes_(suyos(todos)), periodo: sumarVigentes_(suyos(periodo)),
      meses: meses.map((m) => sumarVigentes_(suyos(todos).filter((x) => x.fecha.slice(0, 7) === m)))
    };
  });
  const brecha = (k) => { const v = r.socios.map((s) => cent_(s[k])); return v.length > 1 ? pesos_(Math.max.apply(null, v) - Math.min.apply(null, v)) : 0; };
  r.diferencia = { acumulado: brecha('acumulado'), periodo: brecha('periodo') };
  r.meses = meses;
  return r;
}

/* ---- Inicio ---- */

/** Cada bloque se calcula solo si el usuario tiene permiso para verlo. */
function resumen_(ctx) {
  const hoy = ctx.hoy;
  const inicioMes = hoy.slice(0, 8) + '01';
  const lunes = sumarDias_(hoy, -((new Date(hoy + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const r = { hoy };
  if (ctx.puede('ventas.ver')) {
    const ventas = ctx.db.filas('Ventas').filter((v) => v.estado === 'CONFIRMADA');
    const sumar = (d, h) => pesos_(ventas.filter((v) => v.fecha >= d && v.fecha <= h).reduce((a, v) => a + cent_(v.total), 0));
    // Se compara contra el mismo tramo del período anterior, no contra el período completo.
    const mesAnt = sumarDias_(inicioMes, -1);
    const diaAnt = mesAnt.slice(0, 8) + (hoy.slice(8) > mesAnt.slice(8) ? mesAnt.slice(8) : hoy.slice(8));
    r.ventas = {
      dia: { actual: sumar(hoy, hoy), anterior: sumar(sumarDias_(hoy, -1), sumarDias_(hoy, -1)) },
      semana: { actual: sumar(lunes, hoy), anterior: sumar(sumarDias_(lunes, -7), sumarDias_(hoy, -7)) },
      mes: { actual: sumar(inicioMes, hoy), anterior: sumar(mesAnt.slice(0, 8) + '01', diaAnt) }
    };
    if (ctx.puede('costos.ver')) {
      const delMes = {};
      ventas.filter((v) => v.fecha >= inicioMes).forEach((v) => { delMes[v.ventaId] = true; });
      let conCosto = 0, sinCosto = 0, costo = 0;
      ctx.db.filas('VentasDetalle').filter((d) => delMes[d.ventaId]).forEach((d) => {
        if (d.costoUnitario === null) { sinCosto += cent_(d.neto); return; }
        conCosto += cent_(d.neto);
        costo += Math.round(cent_(d.costoUnitario * d.cantidadBase));
      });
      // El margen se informa solo sobre lo vendido con costo conocido; el resto se declara aparte.
      r.margenMes = {
        estado: conCosto === 0 ? 'NO_DISPONIBLE' : sinCosto ? 'PARCIAL' : 'COMPLETO',
        margen: conCosto ? pesos_(conCosto - costo) : null, ventasConCosto: pesos_(conCosto), ventasSinCosto: pesos_(sinCosto)
      };
    }
  }
  if (ctx.puede('productos.ver')) {
    const activos = ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO');
    const alertas = activos.map((p) => {
      const s = ctx.db.porId('Stock', p.productoId);
      const stock = s ? s.cantidad : 0;
      return { nombre: p.nombre, stock, situacion: situacionStock_(p, stock) };
    });
    const conPrecio = {};
    ctx.db.filas('Presentaciones').forEach((x) => { if (x.precio !== null && x.estado === 'ACTIVO') conPrecio[x.productoId] = true; });
    r.stock = {
      productos: activos.length, sinPrecio: activos.filter((p) => p.precio === null && !conPrecio[p.productoId]).length,
      sinContar: activos.filter((p) => !ctx.db.porId('Stock', p.productoId)).length,
      negativos: alertas.filter((a) => a.situacion === 'NEGATIVO'), criticos: alertas.filter((a) => a.situacion === 'CRITICO')
    };
    if (ctx.puede('costos.ver')) {
      const conStock = activos.map((p) => ({ costo: p.costo, stock: (ctx.db.porId('Stock', p.productoId) || { cantidad: 0 }).cantidad })).filter((x) => x.stock > 0);
      r.stock.valorCosto = pesos_(conStock.filter((x) => x.costo !== null).reduce((a, x) => a + cent_(x.costo * x.stock), 0));
      r.stock.sinCosto = conStock.filter((x) => x.costo === null).length;
    }
  }
  if (ctx.puede('clientes.ver')) {
    const deudores = ctx.db.filas('SaldosClientes').filter((s) => s.saldo > 0);
    r.deudas = { total: pesos_(deudores.reduce((a, s) => a + cent_(s.saldo), 0)), clientes: deudores.length };
  }
  if (ctx.puede('gastos.gestionar')) r.gastosMes = sumarVigentes_(ctx.db.filas('Gastos').filter((g) => g.fecha >= inicioMes));
  if (ctx.puede('retiros.gestionar')) {
    r.retirosMes = ctx.config.socios.filter((s) => s.activo).map((s) => ({
      socio: s.nombre, importe: sumarVigentes_(ctx.db.filas('Retiros').filter((x) => x.socioId === s.id && x.fecha >= inicioMes))
    }));
  }
  return r;
}
