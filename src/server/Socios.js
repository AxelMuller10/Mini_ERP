/** Aportes y retiros de socios. Van aparte de los gastos operativos: no forman parte del resultado del negocio. */
function accionesSocios_() {
  const r = { ambito: 'empresa', permiso: 'retiros.gestionar' };
  const e = { escribe: true };
  return {
    'retiros.listar': Object.assign({}, r, { fn: listarRetiros_ }),
    'retiros.registrar': Object.assign({}, r, e, { fn: registrarRetiro_ }),
    'retiros.anular': Object.assign({}, r, e, { fn: (c, d) => anularEgreso_(c, d, 'Retiros', 'RETIRO') }),
    'aportes.listar': Object.assign({}, r, { fn: listarAportes_ }),
    'aportes.registrar': Object.assign({}, r, e, { fn: registrarAporte_ }),
    'aportes.anular': Object.assign({}, r, e, { fn: anularAporte_ })
  };
}

function registrarRetiro_(ctx, datos) {
  const retiroId = nuevoId_('ret');
  const socio = elegir_(ctx, 'socios', datos.socioId, 'Socio');
  const r = {
    fecha: fechaOperacion_(ctx, datos.fecha), socioId: socio.id, importe: importe_(datos.importe, 'Importe'),
    medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio de pago').id, nota: texto_(datos.nota, 'Nota')
  };
  controlarSaldo_(ctx, datos, [r]);
  ctx.tx.insertar('Retiros', Object.assign({ retiroId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, r));
  moverDinero_(ctx, r.medioId, 'RETIRO', -r.importe, 'RETIRO', retiroId, socio.nombre, r.fecha);
  ctx.tx.auditar('RETIRO_REGISTRADO', 'Retiro', retiroId, null, r);
  return { retiroId };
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

/**
 * División libre: modo PORCENTAJE (suma 100, reparto exacto al centavo) o IMPORTE (suma el total).
 * partes: [{ socioId, valor }]; un socio en 0 no genera registro.
 */
function registrarAporte_(ctx, datos) {
  const total = importe_(datos.importe, 'Importe total');
  const modo = uno_(datos.modo, ['PORCENTAJE', 'IMPORTE'], 'Forma de dividir');
  const vistos = {};
  const partes = lista_(datos.partes, 'Socios', 20).map((p) => {
    const socio = elegir_(ctx, 'socios', objeto_(p, 'Socio').socioId, 'Socio');
    if (vistos[socio.id]) fallo_('Socio repetido: ' + socio.nombre + '.');
    vistos[socio.id] = true;
    return { socio, valor: numero_(p.valor, 'Parte de ' + socio.nombre, { obligatorio: true, min: 0, max: modo === 'PORCENTAJE' ? 100 : undefined }) };
  }).filter((p) => p.valor > 0);
  const suma = partes.reduce((a, p) => a + cent_(p.valor), 0);
  if (suma !== (modo === 'PORCENTAJE' ? 10000 : cent_(total))) {
    fallo_(modo === 'PORCENTAJE' ? 'Los porcentajes suman ' + pesos_(suma) + ' % y deben sumar 100 %.' : 'Las partes suman ' + moneda_(pesos_(suma)) + ' y el aporte es de ' + moneda_(total) + '.');
  }
  const importes = modo === 'IMPORTE' ? partes.map((p) => cent_(p.valor)) : repartir_(cent_(total), partes.map((p) => cent_(p.valor)));
  const grupoId = nuevoId_('apg');
  const comun = {
    grupoId, fecha: fechaOperacion_(ctx, datos.fecha), fechaHora: ctx.ahora, medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio').id,
    nota: texto_(datos.nota, 'Nota'), usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId
  };
  const detalle = partes.map((p, i) => {
    const importe = pesos_(importes[i]);
    if (!importe) return null;
    ctx.tx.insertar('Aportes', Object.assign({ aporteId: nuevoId_('apo'), socioId: p.socio.id, importe, porcentaje: redondear_((importe / total) * 100, 2) }, comun));
    moverDinero_(ctx, comun.medioId, 'APORTE', importe, 'APORTE', grupoId, p.socio.nombre, comun.fecha);
    return { socioId: p.socio.id, importe };
  }).filter(Boolean);
  ctx.tx.auditar('APORTE_REGISTRADO', 'Aporte', grupoId, null, { total, modo, medioId: comun.medioId, fecha: comun.fecha, partes: detalle }, comun.nota);
  return { grupoId, partes: detalle };
}

/** Anula el aporte completo, con todas sus partes. */
function anularAporte_(ctx, datos) {
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const filas = ctx.db.filas('Aportes').filter((a) => a.grupoId === datos.id);
  if (!filas.length) throw new ErrorApp('NO_ENCONTRADO', 'El aporte no existe.');
  if (filas.some((a) => a.estado !== 'CONFIRMADO')) throw new ErrorApp('YA_ANULADO', 'El aporte ya estaba anulado.');
  filas.forEach((a) => ctx.tx.actualizar('Aportes', a.aporteId, { estado: 'ANULADO', anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo }));
  revertirDinero_(ctx, 'APORTE', datos.id);
  ctx.tx.auditar('APORTE_ANULADO', 'Aporte', datos.id, { estado: 'CONFIRMADO' }, { estado: 'ANULADO' }, motivo);
  return {};
}

function listarAportes_(ctx, datos) {
  const r = listarEgresos_(ctx, datos, 'Aportes');
  const todos = ctx.db.filas('Aportes');
  const periodo = filtrarFechas_(todos, datos);
  r.socios = ctx.config.socios.filter((s) => s.activo || todos.some((x) => x.socioId === s.id)).map((s) => ({
    socio: s.nombre, periodo: sumarVigentes_(periodo.filter((x) => x.socioId === s.id)), acumulado: sumarVigentes_(todos.filter((x) => x.socioId === s.id))
  }));
  return r;
}
