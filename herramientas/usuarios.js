#!/usr/bin/env node
/**
 * ============================================================================
 * USUARIOS DEL VISOR
 * ----------------------------------------------------------------------------
 * Administra quién puede entrar al visor. Los usuarios quedan en
 * servidor/usuarios.json (no se versiona). Los cambios valen en el acto, sin
 * reiniciar el servicio.
 *
 *   node herramientas/usuarios.js alta <nombre.apellido>   crea un usuario
 *   node herramientas/usuarios.js clave <nombre.apellido>  le blanquea la contraseña
 *   node herramientas/usuarios.js baja <nombre.apellido>   lo elimina y corta su sesión
 *   node herramientas/usuarios.js panel <nombre.apellido> si|no
 *                                                          le da o le quita el panel del plano
 *   node herramientas/usuarios.js listar                   muestra los usuarios cargados
 *   node herramientas/usuarios.js primero                  si no hay ninguno, lo pide y lo crea
 *                                                          (lo usan INSTALAR.bat y ACTUALIZAR.bat)
 *
 * "alta" y "clave" muestran UNA VEZ una contraseña temporal que vence a las
 * 72 horas. Con ella la persona entra y el visor la obliga a elegir la suya.
 * La temporal se entrega en persona o por un canal distinto al del nombre de
 * usuario, y no se guarda en ningún lado.
 * ============================================================================
 */

const path = require('path');
const auth = require(path.join(__dirname, '..', 'servidor', 'auth.js'));

function validarNombre(nombre) {
    if (!/^[a-z0-9._-]{3,64}$/.test(nombre)) {
        throw new Error('El usuario va en minúsculas, de 3 a 64 caracteres (letras, números, punto, guion o guion bajo). Formato sugerido: nombre.apellido');
    }
}

function mostrarTemporal(nombre, clave) {
    const vence = new Date(Date.now() + auth.HORAS_TEMPORAL * 60 * 60 * 1000);
    console.log('');
    console.log(`  Usuario:              ${nombre}`);
    console.log(`  Contraseña temporal:  ${clave}`);
    console.log(`  Vence:                ${vence.toLocaleString('es-AR')}`);
    console.log('');
    console.log('  Se muestra una sola vez. Al entrar, el visor le pide elegir su');
    console.log('  propia contraseña. Si vence sin usarse: usuarios.js clave ' + nombre);
    console.log('');
}

function estado(registro) {
    if (!registro.temporal) return 'activo';
    return Date.parse(registro.temporalVence) <= Date.now() ? 'temporal VENCIDA' : 'pendiente de primer ingreso';
}

// Sin usuarios no entra nadie. El primero queda con permiso para el panel del plano.
async function primero() {
    if (auth.cantidadDeUsuarios() > 0) return;
    console.log('\n  El visor pide usuario y contraseña, y todavía no hay ninguno cargado.');
    console.log('  Se crea ahora el de la persona que lo administra. Ejemplo: juan.perez');
    const consola = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    const lineas = consola[Symbol.asyncIterator]();
    const preguntar = async (texto) => { process.stdout.write(texto); return (await lineas.next()).value || ''; };
    try {
        for (;;) {
            const nombre = auth.normalizarNombre(await preguntar('  Nombre de usuario (vacío para dejarlo para después): '));
            if (!nombre) {
                console.log('\n  ATENCIÓN: sin usuarios nadie puede entrar. Para crear uno:');
                console.log('    node herramientas/usuarios.js alta nombre.apellido\n');
                process.exitCode = 2;
                return;
            }
            try { validarNombre(nombre); } catch (err) { console.log('  ' + err.message); continue; }
            const clave = auth.generarClaveTemporal();
            auth.guardarUsuarios({ usuarios: { [nombre]: { ...auth.registroTemporal(clave), creado: new Date().toISOString(), panel: true } } });
            mostrarTemporal(nombre, clave);
            await preguntar('  Anotarla y apretar Enter para seguir. ');
            return;
        }
    } finally { consola.close(); }
}

function main() {
    const [accion, nombreCrudo] = process.argv.slice(2);
    const nombre = auth.normalizarNombre(nombreCrudo);
    const datos = auth.leerUsuarios();

    switch (accion) {
        case 'alta': {
            validarNombre(nombre);
            if (datos.usuarios[nombre]) throw new Error(`El usuario "${nombre}" ya existe. Para blanquearle la contraseña: clave ${nombre}`);
            const clave = auth.generarClaveTemporal();
            datos.usuarios[nombre] = { ...auth.registroTemporal(clave), creado: new Date().toISOString() };
            auth.guardarUsuarios(datos);
            console.log(`Usuario "${nombre}" creado.`);
            mostrarTemporal(nombre, clave);
            break;
        }
        case 'clave': {
            if (!datos.usuarios[nombre]) throw new Error(`No existe el usuario "${nombre}".`);
            const clave = auth.generarClaveTemporal();
            Object.assign(datos.usuarios[nombre], auth.registroTemporal(clave), { claveBlanqueada: new Date().toISOString() });
            auth.guardarUsuarios(datos);
            console.log(`Contraseña de "${nombre}" blanqueada. Su sesión abierta, si tenía, deja de valer.`);
            mostrarTemporal(nombre, clave);
            break;
        }
        case 'baja': {
            if (!datos.usuarios[nombre]) throw new Error(`No existe el usuario "${nombre}".`);
            delete datos.usuarios[nombre];
            auth.guardarUsuarios(datos);
            console.log(`Usuario "${nombre}" eliminado. Si tenía una sesión abierta, deja de valer en su próxima consulta.`);
            break;
        }
        case 'panel': {
            if (!datos.usuarios[nombre]) throw new Error(`No existe el usuario "${nombre}".`);
            const valor = String(process.argv[4] || '').toLowerCase().replace('í', 'i');
            if (valor !== 'si' && valor !== 'no') throw new Error(`Falta decir si o no: usuarios.js panel ${nombre} si`);
            if (valor === 'si') datos.usuarios[nombre].panel = true;
            else delete datos.usuarios[nombre].panel;
            auth.guardarUsuarios(datos);
            console.log(valor === 'si'
                ? `"${nombre}" ya puede entrar al panel del plano con su propia contraseña.`
                : `"${nombre}" ya no puede entrar al panel del plano.`);
            break;
        }
        case 'primero': return primero();
        case 'listar': {
            const nombres = Object.keys(datos.usuarios).sort();
            if (nombres.length === 0) console.log('No hay usuarios cargados.');
            for (const n of nombres) {
                const r = datos.usuarios[n];
                console.log(`${n.padEnd(30)} ${estado(r).padEnd(28)} creado ${String(r.creado || '').slice(0, 10)}${r.panel ? '  panel del plano' : ''}`);
            }
            break;
        }
        default:
            console.log('Uso:');
            console.log('  node herramientas/usuarios.js alta <nombre.apellido>');
            console.log('  node herramientas/usuarios.js clave <nombre.apellido>');
            console.log('  node herramientas/usuarios.js baja <nombre.apellido>');
            console.log('  node herramientas/usuarios.js panel <nombre.apellido> si|no');
            console.log('  node herramientas/usuarios.js listar');
            console.log('  node herramientas/usuarios.js primero');
            process.exitCode = accion ? 1 : 0;
    }
}

(async () => main())().catch((err) => {
    console.error('Error:', err.message);
    process.exit(1);
});
