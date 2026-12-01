'use strict';
// Solo CI: se precarga en la API cuando corre con NODE_V8_COVERAGE (tools/ci/coverage.compose.yml).
//
// V8 escribe la cobertura cuando el proceso sale por sí mismo, no cuando lo mata una señal. Los
// casos de abuso reinician la API con `docker compose restart`, que envía SIGTERM. Node es el PID 1
// del contenedor e ignora la señal que los shutdown hooks de Nest se reenvían al cerrar: si después
// algo mantiene vivo el proceso, Docker lo mata con SIGKILL a los 10 s y la cobertura se pierde.
//
// Este manejador vuelca la cobertura en cuanto llega la señal, deja que Nest cierre con normalidad
// y, cuando ya es el único que la atiende (el reenvío final de Nest), vuelca lo que quede y sale.
const v8 = require('node:v8');
const { constants } = require('node:os');

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    v8.takeCoverage();
    if (process.listenerCount(signal) > 1) return;
    v8.stopCoverage();
    process.exit(128 + constants.signals[signal]);
  });
}
