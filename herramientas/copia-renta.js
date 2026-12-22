#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// COPIA DIARIA DE RENTA  (línea de comandos)
// ----------------------------------------------------------------------------
//   node herramientas/copia-renta.js                      muestra las últimas copias
//   node herramientas/copia-renta.js copiar               copia ahora, sin esperar la hora
//   node herramientas/copia-renta.js copiar --forzar      acepta una copia más chica que la anterior
//   node herramientas/copia-renta.js simular              la llena con datos inventados, para probar sin Renta
//   node herramientas/copia-renta.js borrar --confirmar   borra los datos copiados
//
// CÓDIGO DE SALIDA
//   0 = ok   1 = error   3 = base del plano no configurada
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { pool, configurada } = require('../servidor/plano/db');
const copia = require('../servidor/plano/copia-renta');

const PLANO = path.join(__dirname, '..', 'web', 'datos', 'Merlo2026Parcelas-V1.json');
const fecha = (f) => f.toLocaleString('es-AR', { hour12: false });
const total = (filas) => Object.values(filas || {}).reduce((a, b) => a + b, 0);

/** Datos inventados sobre los padrones del plano. Los nombres dicen PRUEBA o DEMO. */
function datosInventados() {
    const zonas = ['RESIDENCIAL R1', 'RESIDENCIAL R2', 'COMERCIAL C1', 'INDUSTRIAL', 'RURAL'];
    const barrios = ['CENTRO DEMO', 'BARRIO DEMO', 'BALNEARIO DEMO', 'RINCON DEMO'];
    const rubros = ['ALMACEN DEMO', 'FARMACIA DEMO', 'HOTEL DEMO'];
    const datos = Object.fromEntries(copia.TABLAS.map((t) => [t, []]));
    const vistos = new Set();

    for (const { properties: p } of JSON.parse(fs.readFileSync(PLANO, 'utf8')).features) {
        const padron = String(p.NRO_RENTA || '').trim();
        const nomencla = String(p.NOMENCLA || '').trim();
        if (!padron || vistos.has(padron)) continue;
        vistos.add(padron);
        const n = Number(padron.replace(/\D/g, '').slice(-6)) || 0;

        datos.renta_padron.push({
            NOMENCLA: nomencla, ACTIVO: '1', NRO_RENTA: padron, CALLE1: 'AV. DEL SOL (DEMO)', NRO: String(n % 3000),
            BARRIO1: barrios[n % 4], ESQ_MED: 'MEDIAL', SUP_TER: 200 + (n % 1800), DESIG_OFI: 'DATO DE PRUEBA',
            BAL_EDIF: n % 3 === 0 ? 'BALDIO' : 'EDIFICADO', MET_FRENTE: 8 + (n % 22), UNIDADES_LOCATIVAS: 1, PORCENTAJE_COPROPIEDAD: null
        });
        for (let i = 0; i <= n % 3; i++) {
            datos.renta_titular.push({
                NOMENCLATURA: nomencla, APELLIDO: ['GONZALEZ PRUEBA', 'LOPEZ DEMO', 'PEREZ PRUEBA'][i], NOMBRE: 'NOMBRE INVENTADO',
                TIPO_DOCUMENTO: 'DNI', DOCUMENTO: String(10000000 + i), CALLE: 'CALLE DE PRUEBA', NUMERACION: String(100 + i),
                PISO: '', DEPARTAMENTO: '', BARRIO: 'BARRIO DEMO', CODIGO_POS: '5881', LOCALIDAD: 'VILLA DE MERLO', PROVINCIA: 'SAN LUIS'
            });
        }
        datos.renta_frente.push({ NRO_RENTAS: padron, CONCEPTO: zonas[n % 5] });
        datos.renta_cuenta.push({ PADRON: padron, CUENTA: '900' + n, CONTRIBUYENTE: 'CONTRIBUYENTE PRUEBA' });
        if (n % 40 === 0) datos.renta_comercio.push({ NOMENCLATURA: nomencla, CTA_COMERCIO: n, CODIGO_RUBRO: n % 3, RUBRO: rubros[n % 3] });
    }
    return datos;
}

async function mostrar() {
    const encendida = process.env.PLANO_COPIA_RENTA === 'true';
    console.log(`\n  La copia está ${encendida ? `ACTIVADA, todos los días a las ${copia.HORA}` : 'APAGADA: el visor consulta a Renta en vivo'}.`);
    const lista = await copia.historial();
    if (!lista.length) console.log('  Todavía no se hizo ninguna.');
    for (const c of lista) {
        console.log(`  ${fecha(c.fin)}  ${c.ok ? `ok, ${total(c.filas)} filas${c.prueba ? ' INVENTADAS' : ''}` : `FALLÓ: ${c.error}`}`);
    }
    console.log('');
}

async function main() {
    const [accion, ...opciones] = process.argv.slice(2);
    if (!configurada()) {
        console.error('\n  La base del plano no está configurada (bloque PLANO_DB_* de servidor/.env).\n');
        process.exitCode = 3;
        return;
    }
    try {
        if (!accion || accion === 'estado') return await mostrar();
        if (accion === 'copiar' || accion === 'simular') {
            const r = accion === 'copiar'
                ? await copia.copiar({ forzar: opciones.includes('--forzar') })
                : await copia.simular(datosInventados());
            if (!r) throw new Error('Ya hay otra copia en curso. Probá de nuevo en un minuto.');
            console.log(`\n  Listo${accion === 'simular' ? ', con datos INVENTADOS' : ` en ${r.segundos} s`}:`);
            for (const [t, n] of Object.entries(r.filas)) console.log(`    ${t.padEnd(16)} ${n}`);
            console.log('');
            return;
        }
        if (accion === 'borrar') {
            if (!opciones.includes('--confirmar')) throw new Error('Esto borra los datos copiados (Renta no se toca). Para hacerlo: copia-renta.js borrar --confirmar');
            await copia.borrar();
            console.log('\n  Copia borrada.\n');
            return;
        }
        throw new Error(`No conozco "${accion}". Se puede: estado, copiar, simular, borrar.`);
    } catch (err) {
        console.error('\n  Error:', err.message, '\n');
        process.exitCode = 1;
    } finally {
        await pool().end();
    }
}

main();
