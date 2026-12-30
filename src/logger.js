'use strict';
// Logger simples com nível configurável (DEBUG, INFO, WARN, ERROR).
const LEVELS = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 };
let current = LEVELS[(process.env.LOG_LEVEL || 'INFO').toUpperCase()] || LEVELS.INFO;
function setLevel(level) { current = LEVELS[String(level || '').toUpperCase()] || current; }
function stamp() { return new Date().toISOString(); }
function log(level, args) {
  if (LEVELS[level] < current) return;
  const line = `[${stamp()}] [${level}]`;
  if (level === 'ERROR') console.error(line, ...args);
  else if (level === 'WARN') console.warn(line, ...args);
  else console.log(line, ...args);
}
module.exports = {
  setLevel,
  debug: (...a) => log('DEBUG', a),
  info: (...a) => log('INFO', a),
  warn: (...a) => log('WARN', a),
  error: (...a) => log('ERROR', a),
};
