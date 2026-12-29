/**
 * Tres roles. El servidor es el único que decide; la interfaz solo oculta.
 *  - SUPER_ADMIN: no es una membresía. Es la cuenta de la propiedad PLATAFORMA_EMAIL. Todo, en todas las empresas, más la plataforma.
 *  - DUENO: gestión completa de su empresa. Sin auditoría, sin lista de empresas, sin alta de empresas (acciones de ámbito 'plataforma').
 *  - OPERADOR: tareas diarias. El dueño puede sumarle o quitarle permisos, salvo los SOLO_DUENO.
 */
const PERMISOS = {
  'productos.ver': 'Ver productos, precios y stock',
  'productos.editar': 'Crear y editar productos y categorías',
  'codigos.vincular': 'Vincular e imprimir códigos de barras',
  'precios.editar': 'Cambiar precios de venta',
  'promociones.editar': 'Crear y editar promociones y combos',
  'costos.ver': 'Ver costos y márgenes',
  'costos.editar': 'Cambiar costos',
  'stock.ajustar': 'Ajustar inventario',
  'clientes.ver': 'Ver clientes y cuentas corrientes',
  'clientes.editar': 'Crear y editar clientes',
  'clientes.credito': 'Definir límites de crédito',
  'ventas.ver': 'Ver ventas',
  'ventas.crear': 'Registrar ventas',
  'ventas.descuentoExtra': 'Superar el descuento máximo',
  'ventas.anular': 'Anular ventas',
  'ventas.importar': 'Importar ventas de otros sistemas (CSV)',
  'cobros.crear': 'Registrar cobros',
  'cobros.anular': 'Anular cobros',
  'ingresos.ver': 'Ver ingresos de mercadería, proveedores y sus costos',
  'ingresos.crear': 'Registrar ingresos, recepciones y proveedores',
  'ingresos.anular': 'Anular ingresos y pagos a proveedores',
  'pedidos.crear': 'Armar pedidos a proveedores (los confirma el dueño)',
  'pedidos.confirmar': 'Confirmar y enviar pedidos a proveedores',
  'proveedores.pagar': 'Registrar pagos a proveedores',
  'caja.ver': 'Ver movimientos de dinero',
  'caja.operar': 'Arquear y mover dinero entre medios',
  'caja.sobregirar': 'Registrar egresos sin saldo suficiente',
  'gastos.gestionar': 'Registrar, ver y anular gastos',
  'retiros.gestionar': 'Registrar, ver y anular aportes y retiros de socios',
  'kpis.ver': 'Ver indicadores y gráficos',
  'usuarios.administrar': 'Administrar usuarios y permisos',
  'config.administrar': 'Configurar la empresa'
};

/** No se pueden otorgar a un operador, aunque la planilla diga lo contrario. */
const SOLO_DUENO = ['stock.ajustar', 'pedidos.confirmar', 'usuarios.administrar', 'config.administrar'];

const ROLES = {
  DUENO: Object.keys(PERMISOS),
  OPERADOR: ['productos.ver', 'codigos.vincular', 'clientes.ver', 'clientes.editar', 'ventas.ver', 'ventas.crear', 'cobros.crear']
};

/** Hasta la 0.3.0 el dueño se guardaba como ADMINISTRADOR. */
function rolDe_(membresia) { return membresia.rol === 'ADMINISTRADOR' ? 'DUENO' : membresia.rol; }

function permisosDe_(membresia) {
  const rol = rolDe_(membresia);
  if (rol === 'DUENO') return ROLES.DUENO.slice();
  if (rol !== 'OPERADOR') return [];
  const extra = JSON.parse(membresia.permisosExtra || '[]');
  const quitados = JSON.parse(membresia.permisosQuitados || '[]');
  return Object.keys(PERMISOS).filter((p) => (ROLES.OPERADOR.indexOf(p) >= 0 || extra.indexOf(p) >= 0) && quitados.indexOf(p) < 0 && SOLO_DUENO.indexOf(p) < 0);
}
