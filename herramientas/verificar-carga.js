#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// VERIFICAR LA CARGA DEL PLANO
// ----------------------------------------------------------------------------
// Prueba con parcelas inventadas que la carga siga siendo segura: que no entre
// un plano distinto del que se simuló, que un plano incompleto se frene y que
// las subdivisiones queden bien en el historial.
//
//   node herramientas/verificar-carga.js
//
// Crea una base aparte (plano_verificar), la usa y la borra. No toca la base
// del plano. Necesita un usuario que pueda crear bases: si el visor ya
// tiene el suyo propio, correrlo con PLANO_DB_USER=postgres y su contraseña.
//
// CÓDIGO DE SALIDA
//   0 = todo bien   1 = algo falló   3 = base no configurada
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const BASE = 'plano_verificar';
const { pool, configurada } = require('../servidor/plano/db');
const imp = require('../servidor/plano/importador');

const X = -65.01, Y = -32.34, M = 0.0002;
const rect = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
const parcela = (i, padron, geometry) => ({
    type: 'Feature',
    properties: { NRO_RENTA: padron, NOMENCLA: padron && '4401000001' + String(i).padStart(6, '0') + '000000' },
    geometry: geometry || rect(X + (i % 50) * M, Y + Math.floor(i / 50) * M, X + (i % 50) * M + M, Y + Math.floor(i / 50) * M + M)
});
const plano = (features) => ({ type: 'FeatureCollection', features });
const base = () => Array.from({ length: 1000 }, (_, i) => parcela(i, '13-' + (5000 + i)));

async function main() {
    if (!configurada()) { console.error('La base del plano no está configurada (servidor/.env).'); process.exit(3); }

    const admin = await pool().connect();
    await admin.query(`DROP DATABASE IF EXISTS ${BASE}`);
    await admin.query(`CREATE DATABASE ${BASE}`);
    const { Pool } = require(require.resolve('pg', { paths: [path.join(__dirname, '..', 'servidor')] }));
    const p2 = new Pool({ ...pool().options, password: pool().options.password, database: BASE });
    p2.on('error', () => {});
    const a = await p2.connect(), b = await p2.connect();

    const preparar = (cli, features, archivo = 'x.json') => imp.prepararLote(cli, { archivo, contenido: JSON.stringify(features), geojson: plano(features) });
    const cargar = async (features) => { const { loteId, delta } = await preparar(a, features); await imp.aplicar(a, loteId); return delta; };
    const vigentes = async () => (await a.query('SELECT count(*)::int AS n FROM parcela_vigente')).rows[0].n;
    const codigo = (c) => (err) => { assert.strictEqual(err.codigo, c, err.message); return true; };

    let mal = 0;
    const probar = async (nombre, fn) => {
        try { await fn(); console.log('  ok     ' + nombre); } catch (err) { mal++; console.log('  FALLA  ' + nombre + '\n         ' + err.message); }
    };

    try {
        const esquema = fs.readFileSync(path.join(__dirname, '..', 'servidor', 'plano', 'esquema.sql'), 'utf8');
        await a.query(esquema);
        await a.query(esquema);

        await probar('primera carga y reimportación sin cambios', async () => {
            assert.strictEqual((await cargar(base())).altas, 1000);
            assert.strictEqual((await cargar(base().reverse())).sin_cambio, 1000);
        });
        await probar('no se puede aplicar un plano si después se simuló otro', async () => {
            const uno = await preparar(a, base());
            await preparar(b, base().slice(0, 995));
            await assert.rejects(imp.aplicar(a, uno.loteId), codigo(409));
            assert.strictEqual(await vigentes(), 1000);
        });
        await probar('dos simulaciones a la vez no se mezclan', async () => {
            const [uno, dos] = await Promise.all([preparar(a, base()), preparar(b, base().slice(0, 990))]);
            assert.deepStrictEqual([uno.delta.sin_cambio, uno.delta.bajas, dos.delta.sin_cambio, dos.delta.bajas], [1000, 0, 990, 10]);
        });
        await probar('un plano incompleto se frena y pide el número exacto', async () => {
            const { loteId, delta } = await preparar(a, base().slice(0, 600));
            assert.strictEqual(delta.confirmar, 400);
            await assert.rejects(imp.aplicar(a, loteId), codigo(422));
            await assert.rejects(imp.aplicar(a, loteId, { confirmar: 399 }), codigo(422));
            assert.strictEqual(await vigentes(), 1000);
            await imp.aplicar(a, loteId, { confirmar: 400 });
            assert.strictEqual(await vigentes(), 600);
            await cargar(base());
        });
        await probar('un plano sin los bloques con datos se frena', async () => {
            const { loteId, delta } = await preparar(a, base().map((_, i) => parcela(i, null)));
            assert.strictEqual(delta.alertas[0].tipo, 'sin_padron');
            await assert.rejects(imp.aplicar(a, loteId), codigo(422));
        });
        await probar('un archivo sin parcelas se rechaza', async () => {
            await assert.rejects(preparar(a, []), codigo(400));
        });
        await probar('un plano no se aplica dos veces', async () => {
            const { loteId } = await preparar(a, base());
            const r = await Promise.allSettled([imp.aplicar(a, loteId), imp.aplicar(b, loteId)]);
            assert.strictEqual(r.filter((x) => x.status === 'fulfilled').length, 1);
        });
        await probar('subdivisión: la original se da de baja y los lotes quedan vinculados', async () => {
            const f = base(), [x0, y0] = f[0].geometry.coordinates[0][0];
            f.splice(0, 1, parcela(2001, '13-9001', rect(x0, y0, x0 + M * 0.3, y0 + M)), parcela(2002, '13-9002', rect(x0 + M * 0.3, y0, x0 + M, y0 + M)));
            const d = await cargar(f);
            assert.deepStrictEqual([d.altas, d.bajas, d.cambios_forma], [2, 1, 0]);
            assert.deepStrictEqual((await imp.historiaParcela(a, '13-9001')).pop().viene_de, ['13-5000']);
            assert.deepStrictEqual((await imp.historiaParcela(a, '13-5000')).pop().paso_a, ['13-9001', '13-9002']);
        });
        await probar('un retoque chico de una parcela sin padrón no es una baja', async () => {
            const f = base(), [x0, y0] = f[1].geometry.coordinates[0][0];
            f[1] = parcela(1, null); await cargar(f);
            f[1] = parcela(1, null, rect(x0, y0, x0 + M * 0.97, y0 + M));
            const d = await cargar(f);
            assert.deepStrictEqual([d.altas, d.bajas, d.cambios_forma], [0, 0, 1]);
        });
        await probar('la capa de cambios separa altas, bajas y retoques', async () => {
            const f = base(), [x0, y0] = f[3].geometry.coordinates[0][0];
            await cargar(f);
            f[2] = parcela(2, '13-7777');
            f[3] = parcela(3, '13-5003', rect(x0, y0, x0 + M * 0.5, y0 + M));
            f.splice(10, 1);
            await cargar(f);
            const { lotes, lote, features } = await imp.cambiosDelPlano(a);
            const tipos = features.map((x) => x.properties.tipo).sort();
            assert.deepStrictEqual(tipos, ['baja', 'cambio_datos', 'cambio_forma']);
            assert.strictEqual(lotes[0].id, lote);
            // Una base vieja, sin los motivos guardados, tiene que dar lo mismo.
            await a.query('UPDATE parcela_version SET motivo_alta = NULL, motivo_baja = NULL');
            await a.query(esquema);
            assert.deepStrictEqual((await imp.cambiosDelPlano(a)).features.map((x) => x.properties.tipo).sort(), tipos);
        });
        await probar('la lista para revisar encuentra los casos y recuerda la respuesta', async () => {
            const f = base();
            f[20] = parcela(20, null);
            f[21] = parcela(21, '13-5022');
            await cargar(f);
            const casos = await imp.paraRevisar(a);
            assert.deepStrictEqual(casos.map((c) => c.tipo).sort(), ['padron_repetido', 'padron_repetido', 'sin_padron']);
            const c = casos.find((x) => x.tipo === 'sin_padron');
            await imp.guardarRevision(a, { huella: c.huella, tipo: c.tipo, estado: 'bien', usuario: 'ana' });
            f.splice(500, 1);
            await cargar(f);
            assert.strictEqual((await imp.paraRevisar(a)).find((x) => x.tipo === 'sin_padron').estado, 'bien');
        });
        await probar('sin puntos no se publica, y el mapa anterior queda como estaba', async () => {
            const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'publicar-'));
            const rutas = { parcelas: path.join(dir, 'a.json'), puntos: path.join(dir, 'b.json') };
            fs.writeFileSync(rutas.parcelas, 'anterior');
            await assert.rejects(imp.publicar(a, rutas), codigo(409));
            assert.strictEqual(fs.readFileSync(rutas.parcelas, 'utf8'), 'anterior');
            fs.rmSync(dir, { recursive: true });
        });
    } finally {
        a.release(); b.release();
        await p2.end();
        await admin.query(`DROP DATABASE IF EXISTS ${BASE}`);
        admin.release();
        await pool().end();
    }
    console.log(mal ? `\n${mal} prueba(s) con falla.` : '\nLa carga funciona bien.');
    process.exit(mal ? 1 : 0);
}

main().catch((err) => { console.error('Error:', err.message); process.exit(1); });
