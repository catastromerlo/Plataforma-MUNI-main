#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// VERIFICAR LA COPIA DE RENTA
// ----------------------------------------------------------------------------
// Le hace las mismas consultas a dos visores, uno en vivo y otro con la copia
// activada, y avisa si responden distinto. No muestra datos de titulares: solo
// el padrón y el nombre del campo que difiere.
//
//   VERIFICAR_USUARIO=... VERIFICAR_CLAVE=... \
//   node herramientas/verificar-copia.js http://localhost:8002 http://localhost:8003 [fichas]
//
// Conviene correrlo recién hecha la copia. Lo que haya cambiado en Renta desde
// entonces aparece como diferencia. Por defecto compara 50 fichas: el visor
// permite 100 consultas por minuto a cada usuario.
//
// CÓDIGO DE SALIDA
//   0 = responden igual   1 = hay diferencias   2 = no se pudo comparar
// ============================================================================
'use strict';

const [EN_VIVO, CON_COPIA, FICHAS = '50'] = process.argv.slice(2);
const RANGOS = [100, 250, 300, 500, 800, 1000, 2000, 5000].map((max, i, t) => ({
    minimo: i ? t[i - 1] : null, maximo: max, minimoExclusivo: i > 0, maximoInclusivo: true
})).concat({ minimo: 5000, maximo: null, minimoExclusivo: true, maximoInclusivo: false });

async function entrar(base) {
    const r = await fetch(base + '/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: process.env.VERIFICAR_USUARIO, clave: process.env.VERIFICAR_CLAVE })
    });
    if (!r.ok) throw new Error(`No se pudo entrar a ${base} (${r.status}). Revisar VERIFICAR_USUARIO y VERIFICAR_CLAVE.`);
    const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    return async (ruta, cuerpo) => {
        const res = await fetch(base + ruta, {
            method: cuerpo ? 'POST' : 'GET', body: cuerpo && JSON.stringify(cuerpo),
            headers: { cookie, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) }
        });
        if (!res.ok) throw new Error(`${base}${ruta.split('?')[0]} respondió ${res.status}`);
        if (res.headers.get('X-Datos-De-Prueba')) throw new Error(`${base} está respondiendo con datos de prueba.`);
        return { datos: await res.json(), recortado: res.headers.get('X-Resultado-Recortado') };
    };
}

const canonico = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const consulta = (o) => '?' + new URLSearchParams(o);

async function main() {
    if (!EN_VIVO || !CON_COPIA || !process.env.VERIFICAR_USUARIO) throw new Error('Faltan datos. Ver el uso al principio de este archivo.');
    const [vivo, copia] = [await entrar(EN_VIVO), await entrar(CON_COPIA)];
    let mal = 0;
    const anotar = (nombre, detalle) => {
        if (detalle) mal++;
        console.log(`  ${detalle ? 'DISTINTO' : 'ok      '} ${nombre}${detalle ? ': ' + detalle : ''}`);
    };

    // Renta no distingue mayúsculas: si un barrio está escrito de dos formas,
    // devuelve cualquiera de las dos. Por eso las listas se comparan en mayúsculas.
    const enMayusculas = (v) => canonico(v).toUpperCase();

    const distintas = (a, b) => a.map(enMayusculas).sort().join() !== b.map(enMayusculas).sort().join();

    // Las listas se comparan sin mirar el orden. Si el resultado vino recortado,
    // cada base pudo elegir otras filas y solo se compara la cantidad.
    const lista = async (nombre, ruta, cuerpo) => {
        const [a, b] = await Promise.all([vivo(ruta, cuerpo), copia(ruta, cuerpo)]);
        if (a.recortado || b.recortado) {
            return anotar(`${nombre} (recortado en ${a.datos.length})`, a.datos.length !== b.datos.length && `${a.datos.length} en vivo, ${b.datos.length} en la copia`);
        }
        const [sa, sb] = [a, b].map((x) => x.datos.map(enMayusculas).sort());
        const [soloA, soloB] = [[sa, new Set(sb)], [sb, new Set(sa)]].map(([x, y]) => x.filter((f) => !y.has(f)).length);
        anotar(`${nombre} (${sa.length})`, (soloA || soloB || sa.length !== sb.length) &&
            `${sa.length} en vivo, ${sb.length} en la copia; ${soloA} filas solo en vivo, ${soloB} solo en la copia`);
    };

    const [oa, ob] = await Promise.all([vivo('/api/opciones'), copia('/api/opciones')]);
    for (const c of ['zonificaciones', 'barrios']) {
        anotar(`lista de ${c}`, distintas(oa.datos[c], ob.datos[c]) && 'no coincide');
    }
    const [zona] = oa.datos.zonificaciones, [barrio] = oa.datos.barrios;
    const [ra, rb] = await Promise.all([vivo('/api/comercios/opciones'), copia('/api/comercios/opciones')]);
    anotar('lista de rubros', distintas(ra.datos.rubros, rb.datos.rubros) && 'no coincide');

    await lista('filtro por superficie', '/api/filtrar' + consulta({ supMin: 500, supMax: 540 }));
    await lista('filtro por frente y baldío', '/api/filtrar' + consulta({ frenteMin: 10, frenteMax: 12, edificacion: 'baldio' }));
    if (zona) await lista('filtro por zona', '/api/filtrar' + consulta({ zonificacion: zona, supMax: 400 }));
    if (barrio) await lista('filtro por barrio', '/api/filtrar' + consulta({ barrio, supMin: 300 }));
    await lista('filtro sin criterios', '/api/filtrar');
    for (const rubro of ra.datos.rubros.slice(0, 3)) await lista('comercios de un rubro', '/api/comercios' + consulta({ rubro }));
    await lista('informe: estados', '/api/informe/estados-edificacion');
    await lista('informe: superficies en el mapa', '/api/informe/mapa-superficies', { rangos: RANGOS });
    await lista('informe: superficies por zona', '/api/informe/distribucion-zonas', { rangos: RANGOS });
    await lista('superficie (consulta vieja)', '/api/superficie' + consulta({ min: 600, max: 620 }));

    // Fichas salteadas por todo el padrón, para no mirar siempre las mismas.
    const parcelas = (await vivo('/api/informe/estados-edificacion')).datos.map((p) => p.PADRON).sort();
    const paso = Math.max(1, Math.floor(parcelas.length / Number(FICHAS)));
    const elegidos = parcelas.filter((_, i) => i % paso === 0).slice(0, Number(FICHAS));
    await lista('informe: superficies', '/api/informe/superficies', { padrones: elegidos.slice(0, 200) });
    const nomenclaturas = new Map();
    for (let i = 0; i < elegidos.length; i += 200) {
        for (const p of (await vivo('/api/informe/superficies', { padrones: elegidos.slice(i, i + 200) })).datos) nomenclaturas.set(p.PADRON, p.NOMENCLA);
    }
    let iguales = 0, conTitular = 0;
    for (const padron of elegidos) {
        const ruta = '/api/catastro' + consulta({ padron, nomenclatura: nomenclaturas.get(padron) || '' });
        const [{ datos: a }, { datos: b }] = await Promise.all([vivo(ruta), copia(ruta)]);
        delete b._COPIA;
        if (a.CANTIDAD_TITULARES) conTitular++;
        const campos = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((c) => canonico(a[c]) !== canonico(b[c]));
        if (campos.length) anotar(`ficha ${padron}`, campos.join(', ')); else iguales++;
    }
    console.log(`  ${iguales} de ${elegidos.length} fichas iguales (${conTitular} con titular).`);
    if (elegidos.length && !conTitular) anotar('fichas', 'ninguna trajo titular, la comparación no prueba nada');
    console.log(mal ? `\n  ${mal} diferencia(s).\n` : '\n  La copia responde igual que Renta en vivo.\n');
    process.exitCode = mal ? 1 : 0;
}

main().catch((err) => { console.error('\n  ' + err.message + '\n'); process.exitCode = 2; });
