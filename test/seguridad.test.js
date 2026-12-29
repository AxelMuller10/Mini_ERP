const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { crear, cliente, escenario } = require('./simulador');

test('solo quedan expuestas al navegador las funciones previstas', () => {
  const { sandbox } = crear();
  const publicas = Object.keys(sandbox).filter((k) => typeof sandbox[k] === 'function' && !k.endsWith('_'));
  assert.deepEqual(publicas.sort(), ['api', 'doGet', 'estadoInstalacion', 'instalar', 'respaldar']);
});

test('instalar y estadoInstalacion rechazan a quien no es dueño del script', () => {
  const g = crear();
  for (const email of ['', 'intruso@gmail.com']) {
    g.estado.emailActivo = email;
    assert.throws(() => g.sandbox.instalar(), /dueño/);
    assert.throws(() => g.sandbox.estadoInstalacion(), /dueño/);
  }
  assert.equal(g.planillas.size, 0);
});

test('instalación y creación de empresa idempotentes, y recuperables si fallan a mitad', () => {
  const g = crear();
  g.sandbox.instalar();
  g.sandbox.instalar();
  assert.equal(g.planillas.size, 1);
  assert.equal(g.tabla(g.central().id, 'Usuarios').length, 1);
  const plat = cliente(g, null, null);
  const alta = { nombre: 'Demo', slug: 'demo', adminEmail: 'a@gmail.com', adminNombre: 'A' };
  const crearSS = g.sandbox.SpreadsheetApp.create;
  g.sandbox.SpreadsheetApp.create = () => { throw new Error('cuota'); };
  assert.equal(plat.falla('plataforma.crearEmpresa', alta).codigo, 'ERROR_INTERNO');
  g.sandbox.SpreadsheetApp.create = crearSS;
  const r = plat.ok('plataforma.crearEmpresa', alta);
  assert.deepEqual(r.problemas, []);
  assert.equal(plat.falla('plataforma.crearEmpresa', alta).codigo, 'DUPLICADO');
  assert.equal(g.tabla(g.central().id, 'Empresas').length, 1);
  const rep = plat.ok('plataforma.repararEmpresa', { empresaId: r.empresaId });
  assert.deepEqual(rep.cambios, []);
  // Una columna agregada en una versión futura se suma sin tocar datos
  const ss = g.planillas.get(g.tabla(g.central().id, 'Empresas')[0].spreadsheetId);
  const hoja = ss.getSheetByName('Productos');
  hoja.datos[0].pop();
  const c2 = plat.ok('plataforma.repararEmpresa', { empresaId: r.empresaId }).cambios;
  assert.match(c2[0], /^respaldo previo/);
  assert.deepEqual(c2.slice(1), ['Productos: proveedorId']);
});

test('20. aislamiento: un usuario no llega a otra empresa por ninguna acción', () => {
  const e = escenario();
  const prod = e.admin.ok('productos.guardar', { nombre: 'Demo secreto', unidadBase: 'unidad', precio: 1 }).productoId;
  const todas = e.g.sandbox.acciones_();
  const tokenB = e.entrar('beto@gmail.com');
  const cruzado = cliente(e.g, tokenB, e.A);
  let n = 0;
  for (const [accion, def] of Object.entries(todas)) {
    if (def.ambito !== 'empresa') continue;
    assert.equal(cruzado.falla(accion, {}).codigo, 'SIN_ACCESO', accion);
    n++;
  }
  assert.ok(n >= 25);
  // Con la empresa propia pero un identificador ajeno, el registro no existe
  assert.match(e.adminB.falla('stock.ajustar', { productoId: prod, tipo: 'MERMA', cantidad: 1, motivo: 'x' }).mensaje, /inexistente/);
  const memA = e.g.tabla(e.g.central().id, 'Membresias').find((m) => m.empresaId === e.A);
  assert.equal(e.adminB.falla('usuarios.guardar', { membresiaId: memA.membresiaId, nombre: 'x', rol: 'OPERADOR', estado: 'INACTIVO' }).codigo, 'NO_ENCONTRADO');
  for (const id of [undefined, null, {}, 'x', '__proto__']) assert.equal(cliente(e.g, tokenB, id).falla('productos.catalogo').codigo, 'SIN_ACCESO');
  assert.ok(!JSON.stringify(e.admin.ok('contexto')).includes(e.ssA), 'no se expone el id de planilla');
});

test('tres roles: el Super Admin entra a todo; dueño y operador no ven auditoría, empresas ni respaldos', () => {
  const e = escenario();
  const plataforma = Object.entries(e.g.sandbox.acciones_()).filter(([, d]) => d.ambito === 'plataforma').map(([a]) => a);
  assert.ok(['plataforma.auditoria', 'plataforma.empresas', 'plataforma.crearEmpresa', 'plataforma.restaurar'].every((a) => plataforma.includes(a)));
  const antes = e.g.tabla(e.g.central().id, 'Empresas').length;
  for (const quien of [e.admin, e.oper]) {
    for (const a of plataforma) assert.equal(quien.falla(a, { nombre: 'X', slug: 'x', adminEmail: 'x@gmail.com', adminNombre: 'X' }).codigo, 'SIN_PERMISO', a);
    const c = quien.ok('contexto');
    assert.equal(c.esPlataforma, false);
    assert.deepEqual(c.empresas.map((x) => x.empresaId), [e.A]);
  }
  assert.equal(e.admin.falla('auditoria.listar').codigo, 'ACCION_DESCONOCIDA');
  assert.equal(e.g.tabla(e.g.central().id, 'Empresas').length, antes);
  e.g.estado.emailActivo = 'dueno@gmail.com';
  const sup = cliente(e.g, null, e.A);
  assert.equal(sup.ok('contexto').empresas.length, 2);
  sup.ok('clientes.guardar', { nombre: 'Desde soporte' });
  const aud = sup.ok('plataforma.auditoria', { q: 'cliente_creado' }).filas[0];
  assert.equal(aud.usuarioEmail, 'dueno@gmail.com');
  assert.equal(aud.empresa, "Los Miller's");
  assert.ok(sup.ok('plataforma.auditoria', { empresaId: e.B }).filas.every((a) => a.empresaId === e.B));
});

test('un operador nunca puede ajustar stock, administrar usuarios ni configurar, ni con la planilla alterada', () => {
  const e = escenario();
  const emp = e.admin.ok('usuarios.listar').filas.find((x) => x.email === 'emp@gmail.com');
  assert.equal(e.admin.falla('usuarios.guardar', { membresiaId: emp.membresiaId, nombre: 'E', rol: 'OPERADOR', permisos: ['stock.ajustar'] }).codigo, 'DATO_INVALIDO');
  const hoja = e.g.central().getSheetByName('Membresias');
  const col = hoja.datos[0].indexOf('permisosExtra');
  hoja.datos.find((f) => f[0] === emp.membresiaId)[col] = JSON.stringify(['stock.ajustar', 'usuarios.administrar', 'config.administrar']);
  e.g.limpiarCache();
  for (const a of ['stock.ajustar', 'stock.contar', 'usuarios.listar', 'config.guardar']) assert.equal(e.oper.falla(a, {}).codigo, 'SIN_PERMISO', a);
});

test('sin identidad verificada no hay acceso', () => {
  const e = escenario();
  assert.equal(cliente(e.g, null, e.A).falla('productos.catalogo').codigo, 'SIN_SESION');
  assert.equal(cliente(e.g, 'f'.repeat(64), e.A).falla('productos.catalogo').codigo, 'SESION_VENCIDA');
  assert.equal(e.g.api({ accion: 'constructor', datos: {} }).error.codigo, 'ACCION_DESCONOCIDA');
  assert.equal(e.g.api(null).ok, false);
});

test('ingreso OIDC: rechaza estado alterado, nonce, destinatario, correo no confiable, otro navegador y ticket reutilizado', () => {
  const e = escenario();
  assert.equal(e.g.ingresar('ana@gmail.com', { state: 'a.b.99999999999999.c' }).ok, false);
  for (const reclamos of [{ nonce: 'x' }, { aud: 'otra' }, { iss: 'https://malo' }, { exp: 1 }, { email_verified: false }, { email: 'ana@hotmail.com' }]) {
    assert.equal(e.g.ingresar('ana@gmail.com', { reclamos }).ok, false, JSON.stringify(reclamos));
  }
  assert.equal(e.g.ingresar('ana@gmail.com', { verificador: 'otro' }).error.codigo, 'INGRESO_INVALIDO');
  const r = e.g.ingresar('ana@gmail.com');
  assert.equal(r.ok, true);
  assert.equal(e.g.api({ accion: 'ingreso.canjear', datos: { ticket: r.ticket, verificador: r.verificador } }).ok, false);
  assert.equal(e.g.ingresar('desconocido@gmail.com').error.codigo, 'SIN_ACCESO');
  // El correo ya vinculado a una cuenta no sirve con otra cuenta de Google
  assert.equal(e.g.ingresar('ana@gmail.com', { reclamos: { sub: 'otra-persona' } }).error.codigo, 'SIN_ACCESO');
  assert.ok(!JSON.stringify(e.g.tabla(e.g.central().id, 'Sesiones')).includes(r.datos.token), 'el token no se guarda en claro');
});

test('salir revoca la sesión; vencida no sirve; desactivar usuario o empresa corta el acceso', () => {
  const e = escenario();
  const t = e.entrar('ana@gmail.com');
  const c = cliente(e.g, t, e.A);
  c.ok('productos.catalogo');
  c.ok('ingreso.salir');
  assert.equal(c.falla('productos.catalogo').codigo, 'SESION_VENCIDA');
  const u = e.admin.ok('usuarios.listar').filas.find((x) => x.email === 'emp@gmail.com');
  e.admin.ok('usuarios.guardar', { membresiaId: u.membresiaId, nombre: 'Empleado', rol: 'OPERADOR', estado: 'INACTIVO' });
  assert.equal(e.oper.falla('productos.catalogo').codigo, 'SIN_ACCESO');
  e.g.central().getSheetByName('Sesiones').datos.slice(1).forEach((f) => { f[3] = '2020-01-01T00:00:00.000Z'; });
  e.g.limpiarCache();
  assert.equal(e.admin.falla('productos.catalogo').codigo, 'SESION_VENCIDA');
  e.g.estado.emailActivo = 'dueno@gmail.com';
  e.plat.ok('plataforma.estadoEmpresa', { empresaId: e.B, estado: 'INACTIVA' });
  e.g.estado.emailActivo = '';
  assert.equal(cliente(e.g, e.entrar('beto@gmail.com'), e.B).falla('productos.catalogo').codigo, 'SIN_ACCESO');
});

test('permisos por usuario: se agregan y se quitan; nunca queda la empresa sin administrador', () => {
  const e = escenario();
  const filas = e.admin.ok('usuarios.listar').filas;
  const emp = filas.find((x) => x.email === 'emp@gmail.com');
  e.admin.ok('usuarios.guardar', { membresiaId: emp.membresiaId, nombre: 'Empleado', rol: 'OPERADOR', permisos: ['productos.ver', 'gastos.gestionar'] });
  e.oper.ok('gastos.listar');
  assert.equal(e.oper.falla('ventas.listar').codigo, 'SIN_PERMISO');
  assert.equal(e.oper.falla('usuarios.guardar', { email: 'x@gmail.com', nombre: 'x', rol: 'DUENO' }).codigo, 'SIN_PERMISO');
  const luis = filas.find((x) => x.email === 'luis@gmail.com');
  const ana = filas.find((x) => x.email === 'ana@gmail.com');
  e.admin.ok('usuarios.guardar', { membresiaId: luis.membresiaId, nombre: 'Luis', rol: 'OPERADOR' });
  assert.equal(e.admin.falla('usuarios.guardar', { membresiaId: ana.membresiaId, nombre: 'Ana', rol: 'OPERADOR' }).codigo, 'ULTIMO_ADMIN');
});

test('el operador no recibe costos ni puede cambiar precios', () => {
  const e = escenario();
  e.admin.ok('productos.guardar', { nombre: 'Demo', unidadBase: 'unidad', precio: 10, costo: 7 });
  const emp = e.admin.ok('usuarios.listar').filas.find((x) => x.email === 'emp@gmail.com');
  e.admin.ok('usuarios.guardar', { membresiaId: emp.membresiaId, nombre: 'E', rol: 'OPERADOR', permisos: ['productos.ver', 'productos.editar'] });
  const p = e.oper.ok('productos.catalogo').productos[0];
  assert.ok(!('costo' in p));
  assert.equal(e.oper.falla('productos.guardar', Object.assign({}, p, { precio: 11 })).codigo, 'SIN_PERMISO');
  assert.equal(e.oper.falla('productos.guardar', { nombre: 'Demo 2', unidadBase: 'unidad', costo: 3 }).codigo, 'SIN_PERMISO');
  e.oper.ok('productos.guardar', Object.assign({}, p, { ubicacion: 'A1' }));
  assert.equal(e.admin.ok('productos.catalogo').productos[0].costo, 7);
});

test('las fórmulas se guardan como texto y la página no permite inyectar código', () => {
  const e = escenario();
  const enviados = [];
  const orig = e.g.sandbox.Sheets.Spreadsheets.batchUpdate;
  e.g.sandbox.Sheets.Spreadsheets.batchUpdate = (r, id) => { enviados.push(JSON.stringify(r)); return orig(r, id); };
  e.admin.ok('clientes.guardar', { nombre: '=IMPORTRANGE("x")' });
  assert.ok(enviados.some((s) => s.includes('"stringValue":"=IMPORTRANGE')) && enviados.every((s) => !s.includes('formulaValue')));
  const html = e.g.sandbox.doGet({ parameter: { code: '</script><script>alert(1)</script>', state: 'x' } }).getContent();
  assert.ok(!html.includes('alert(1)'));
});

test('dos operaciones a la vez: la segunda espera o se rechaza sin guardar', () => {
  const e = escenario();
  e.g.estado.bloqueado = true;
  assert.equal(e.admin.falla('clientes.guardar', { nombre: 'x' }).codigo, 'OCUPADO');
  e.g.estado.bloqueado = false;
  e.admin.ok('clientes.guardar', { nombre: 'x' });
  assert.equal(e.g.estado.bloqueado, false);
});

test('configuración: valida colores, logo y no permite borrar elementos usados', () => {
  const e = escenario();
  const c = e.admin.ok('config.leer');
  assert.equal(e.admin.falla('config.guardar', { marca: { colorPrimario: 'red;}', colorSecundario: '#000000' } }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.falla('config.guardar', { marca: Object.assign({}, c.marca, { logo: 'data:image/svg+xml;base64,AAAA' }) }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.falla('config.guardar', { mediosPago: c.mediosPago.slice(1) }).codigo, 'DATO_INVALIDO');
  const r = e.admin.ok('config.guardar', { socios: [{ id: 'socio1', nombre: 'Ana' }, { id: 'socio2', nombre: 'Luis' }, { nombre: 'Nuevo' }] });
  assert.equal(r.socios.length, 3);
  assert.equal(e.oper.falla('config.guardar', { socios: r.socios }).codigo, 'SIN_PERMISO');
});
