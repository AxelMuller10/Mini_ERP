/** Clientes, cuentas corrientes y cobros. El saldo solo cambia mediante movimientos. */
function accionesClientes_() {
  return {
    'clientes.listar': { ambito: 'empresa', permiso: 'clientes.ver', fn: listarClientes_ },
    'clientes.cuenta': { ambito: 'empresa', permiso: 'clientes.ver', fn: cuentaCliente_ },
    'clientes.guardar': { ambito: 'empresa', permiso: 'clientes.editar', escribe: true, fn: guardarCliente_ },
    'cobros.registrar': { ambito: 'empresa', permiso: 'cobros.crear', escribe: true, fn: registrarCobro_ },
    'cobros.anular': { ambito: 'empresa', permiso: 'cobros.anular', escribe: true, fn: anularCobro_ }
  };
}

function saldoCliente_(ctx, id) { return (ctx.db.porId('SaldosClientes', id) || { saldo: 0 }).saldo; }

function listarClientes_(ctx) {
  return ctx.db.filas('Clientes').map((c) => {
    const saldo = saldoCliente_(ctx, c.clienteId);
    return Object.assign({}, c, { saldo, excedido: c.limiteCredito !== null && saldo > c.limiteCredito });
  });
}

function guardarCliente_(ctx, datos) {
  const previo = datos.clienteId ? ctx.db.porId('Clientes', datos.clienteId) : null;
  if (datos.clienteId && !previo) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const c = {
    nombre: texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 120 }),
    telefono: texto_(datos.telefono, 'Teléfono', { max: 40 }),
    email: datos.email ? email_(datos.email) : null,
    direccion: texto_(datos.direccion, 'Dirección'),
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }),
    limiteCredito: numero_(datos.limiteCredito, 'Límite de crédito', { min: 0 }),
    estado: uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado')
  };
  if (c.limiteCredito !== (previo ? previo.limiteCredito : null)) exigir_(ctx, 'clientes.credito');
  if (previo) {
    if (datos.version !== previo.version) throw new ErrorApp('CONFLICTO', 'Otra persona modificó este cliente. Volvé a abrirlo antes de guardar.');
    const dif = diferencias_(previo, c) || fallo_('No hay cambios para guardar.');
    ctx.tx.actualizar('Clientes', previo.clienteId, Object.assign({ version: previo.version + 1, modificadoEn: ctx.ahora }, c));
    ctx.tx.auditar('CLIENTE_MODIFICADO', 'Cliente', previo.clienteId, dif.antes, dif.despues);
    return { clienteId: previo.clienteId };
  }
  const clienteId = nuevoId_('cli');
  ctx.tx.insertar('Clientes', Object.assign({ clienteId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, c));
  ctx.tx.auditar('CLIENTE_CREADO', 'Cliente', clienteId, null, c);
  return { clienteId };
}

/** importe con signo: positivo aumenta la deuda, negativo la reduce. */
function moverCuenta_(ctx, clienteId, tipo, importe, refTipo, refId) {
  const actual = ctx.db.porId('SaldosClientes', clienteId);
  const saldo = pesos_(cent_(actual ? actual.saldo : 0) + cent_(importe));
  if (actual) ctx.tx.actualizar('SaldosClientes', clienteId, { saldo, modificadoEn: ctx.ahora });
  else ctx.tx.insertar('SaldosClientes', { clienteId, saldo, modificadoEn: ctx.ahora });
  ctx.tx.insertar('MovCuentaCorriente', {
    movCcId: nuevoId_('mcc'), fecha: ctx.hoy, fechaHora: ctx.ahora, clienteId, tipo, importe, saldoPosterior: saldo, refTipo, refId,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
  return saldo;
}

function cuentaCliente_(ctx, datos) {
  const c = ctx.db.porId('Clientes', datos.clienteId);
  if (!c) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const medios = nombresLista_(ctx, 'mediosPago');
  const pagos = {};
  ctx.db.filas('Pagos').forEach((p) => { (pagos[p.refId] = pagos[p.refId] || []).push(medios[p.medioId]); });
  const filas = ctx.db.filas('MovCuentaCorriente').filter((m) => m.clienteId === c.clienteId).reverse();
  const r = paginar_(filas, datos);
  r.filas = r.filas.map((m) => {
    const ref = ctx.db.porId(m.refTipo === 'COBRO' ? 'Cobros' : 'Ventas', m.refId);
    return Object.assign({}, m, {
      numero: ref ? ref.numero : null, refEstado: ref ? ref.estado : null, medios: m.refTipo === 'COBRO' ? (pagos[m.refId] || []).join(', ') : ''
    });
  });
  r.cliente = Object.assign({}, c, { saldo: saldoCliente_(ctx, c.clienteId) });
  return r;
}

function registrarCobro_(ctx, datos) {
  const c = ctx.db.porId('Clientes', datos.clienteId);
  if (!c) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const pagos = validarPagos_(ctx, datos.pagos);
  const total = pesos_(pagos.reduce((a, p) => a + cent_(p.importe), 0));
  if (!total) fallo_('Ingresá el importe cobrado.');
  const saldo = saldoCliente_(ctx, c.clienteId);
  if (cent_(total) > cent_(saldo)) {
    pedirConfirmacion_(datos, [{ tipo: 'SALDO_A_FAVOR', mensaje: 'El cobro supera la deuda: quedará saldo a favor del cliente.' }]);
  }
  const cobroId = nuevoId_('cob');
  const numero = siguienteNumero_(ctx, 'cobro');
  ctx.tx.insertar('Cobros', {
    cobroId, numero, fecha: ctx.hoy, fechaHora: ctx.ahora, clienteId: c.clienteId, total,
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO',
    opId: ctx.tx.meta.opId
  });
  registrarPagos_(ctx, pagos, 'COBRO', cobroId, 'COBRO_CUENTA', c.nombre);
  const saldoPosterior = moverCuenta_(ctx, c.clienteId, 'PAGO', -total, 'COBRO', cobroId);
  ctx.tx.auditar('COBRO_REGISTRADO', 'Cobro', cobroId, { saldo }, { saldo: saldoPosterior, total, pagos });
  return { cobroId, numero, total, saldo: saldoPosterior };
}

function anularCobro_(ctx, datos) {
  const { fila } = marcarAnulado_(ctx, 'Cobros', datos, 'COBRO_ANULADO', 'Cobro');
  revertirDinero_(ctx, 'COBRO', fila.cobroId);
  return { saldo: moverCuenta_(ctx, fila.clienteId, 'ANULACION_PAGO', fila.total, 'COBRO', fila.cobroId) };
}
